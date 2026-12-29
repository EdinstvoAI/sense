import { writeInterpolatedParameters } from './dsp.js';
import {
  AUDIO_WORKLET_PROCESSOR_NAME,
  AUDIO_WORKLET_PROCESSOR_SOURCE,
  FOUNDATION_AUDIO_PROGRAM_ID,
  createSenseAudioProcessor,
  isAudioInstrumentId,
  isTrustedAudioProgram,
} from './processor.js';
import type { SenseAudioProcessor } from './processor.js';
import { createAudioQualityController } from './quality.js';
import { AUDIO_LIMITS } from './types.js';
import type {
  AdapterNotice,
  AudioContextLike,
  AudioFrameAnchor,
  AudioInstrumentId,
  AudioTelemetry,
  AudioWorkletNodeLike,
  EngineError,
  ManagedAudioBackend,
  OperationContext,
  OperationScope,
  ParameterTransition,
  ParameterUpdate,
  PreparedAudio,
  ProfilePlan,
  Result,
  SemanticParameters,
  SessionSeconds,
  SessionStart,
} from './types.js';

export interface AudioBackendOptions {
  readonly context: AudioContextLike | null;
  readonly nowMs?: () => number;
  readonly instrument?: AudioInstrumentId;
  readonly initialQuality?: 'high' | 'medium' | 'low';
  readonly degradeAfterBlocks?: number;
  readonly recoverAfterBlocks?: number;
}

/**
 * Создаёт звуковой backend Sense Engine, совместимый с контрактом Runtime (AudioBackend / PreparedAudio):
 * - Web Audio API / AudioWorklet адаптация + доверенный zero-alloc DSP-процессор;
 * - адаптивная сложность DSP, плавные переходы параметров, fail-safe тишина;
 * - обработка системных прерываний (iOS/Android/звонки) и гарантированное освобождение ресурсов.
 */
export function createAudioBackend(options: AudioBackendOptions): ManagedAudioBackend {
  const { context: audioCtx } = options;
  const nowMs = options.nowMs ?? (() => 0);

  if (!audioCtx || !Number.isFinite(audioCtx.sampleRate) || audioCtx.sampleRate < AUDIO_LIMITS.minSampleRate) {
    return {
      async prepare() {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
      telemetry(): AudioTelemetry {
        return Object.freeze({
          sampleRate: 0,
          contextState: 'unavailable',
          qualityTier: 'low',
          instrument: options.instrument && isAudioInstrumentId(options.instrument) ? options.instrument : 'felt-piano',
          renderedFrames: 0,
          renderedBlocks: 0,
          peakAmplitude: 0,
          limiterEngagements: 0,
          failSafeMuted: true,
          faultCount: 0,
          interruptions: 0,
          recoveries: 0,
          lastBlockMs: 0,
          activeNodes: 0,
        });
      },
      setInstrument(): Result<void, EngineError> {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
      handleInterruption(): void {},
      async handleResume(): Promise<Result<void, EngineError>> {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
    };
  }

  const ctx = audioCtx;
  const quality = createAudioQualityController({
    sampleRate: ctx.sampleRate,
    initialTier: options.initialQuality,
    degradeAfterBlocks: options.degradeAfterBlocks,
    recoverAfterBlocks: options.recoverAfterBlocks,
  });

  // Предвыделенный scratch-объект параметров для zero-alloc рендера квантов.
  const scratchParams: Record<keyof SemanticParameters, number> = {
    energy: 0.5,
    valence: 0.5,
    tension: 0.25,
    warmth: 0.5,
    depth: 0.5,
    density: 0.5,
    organic: 0.5,
    motion: 0.4,
    complexity: 0.5,
    rhythm: 0.3,
    variation: 0.5,
  };

  let selectedInstrument: AudioInstrumentId = options.instrument && isAudioInstrumentId(options.instrument)
    ? options.instrument
    : 'felt-piano';
  let processor: SenseAudioProcessor | null = null;
  let workletNode: AudioWorkletNodeLike | null = null;
  let workletModuleLoaded = false;
  let activeReport: ((notice: AdapterNotice<'audio'>) => void) | null = null;
  let activeScope: OperationScope | null = null;
  let currentParams: SemanticParameters | null = null;
  let pendingTransition: ParameterTransition | null = null;

  let active = false;
  let interrupted = false;
  let renderedFrames = 0;
  let renderedBlocks = 0;
  let interruptions = 0;
  let recoveries = 0;
  let lastBlockMs = 0;
  let anchorBaseFrame = 0;
  let anchorBaseTimeSec = 0;

  return {
    async prepare(
      plan: ProfilePlan['audio'],
      context: OperationContext,
      report: (notice: AdapterNotice<'audio'>) => void,
    ): Promise<Result<PreparedAudio, EngineError>> {
      if (context.cancellation.aborted) {
        return { ok: false, error: { code: 'cancelled' } };
      }
      if (ctx.state === 'closed') {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: false } };
      }

      const programId = plan.programId || FOUNDATION_AUDIO_PROGRAM_ID;
      if (!isTrustedAudioProgram(programId)) {
        return {
          ok: false,
          error: { code: 'profile-program-unavailable', output: 'audio', programId },
        };
      }

      // При наличии AudioWorklet в окружении загружаем доверенный модуль и создаём узел.
      if (ctx.addWorkletModule && ctx.createWorkletNode) {
        try {
          if (!workletModuleLoaded) {
            await ctx.addWorkletModule(AUDIO_WORKLET_PROCESSOR_SOURCE);
            workletModuleLoaded = true;
          }
          if (context.cancellation.aborted) {
            return { ok: false, error: { code: 'cancelled' } };
          }
          workletNode?.disconnect();
          workletNode = ctx.createWorkletNode(AUDIO_WORKLET_PROCESSOR_NAME);
          workletNode.connectToDestination();
          workletNode.port.postMessage({ type: 'seed', value: plan.seed });
          workletNode.port.postMessage({ type: 'instrument', value: selectedInstrument });
          workletNode.port.postMessage({ type: 'silence' });
        } catch {
          workletNode?.disconnect();
          workletNode = null;
          return { ok: false, error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: true } };
        }
      }

      processor = createSenseAudioProcessor(programId, ctx.sampleRate, plan.seed, selectedInstrument);
      selectedInstrument = processor.instrument();
      activeReport = report;
      activeScope = context.scope;
      interrupted = ctx.state === 'interrupted';
      active = false;
      quality.reset();

      let disposed = false;

      const prepared: PreparedAudio = {
        output: 'audio',

        async arm(start: SessionStart, opCtx: OperationContext) {
          if (disposed || !processor) return { ok: false, error: { code: 'invalid-state' } };
          if (opCtx.cancellation.aborted) return { ok: false, error: { code: 'cancelled' } };
          if (ctx.state === 'closed') {
            return { ok: false, error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: false } };
          }
          activeScope = opCtx.scope;
          currentParams = start.initialParameters;
          pendingTransition = null;
          anchorBaseFrame = start.firstAudioFrame;
          anchorBaseTimeSec = ctx.currentTime;
          processor.reset(start.profile.audio.seed);
          workletNode?.port.postMessage({ type: 'params', params: start.initialParameters });
          workletNode?.port.postMessage({ type: 'gain', value: AUDIO_LIMITS.maxMasterGain });
          return {
            ok: true,
            value: {
              output: 'audio',
              scope: opCtx.scope,
              firstAudioFrame: start.firstAudioFrame,
            },
          };
        },

        async activate(opCtx: OperationContext) {
          if (disposed || !processor) return { ok: false, error: { code: 'invalid-state' } };
          if (opCtx.cancellation.aborted) return { ok: false, error: { code: 'cancelled' } };
          if (ctx.state === 'closed') {
            return { ok: false, error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: false } };
          }
          try {
            if (ctx.state !== 'running') {
              await ctx.resume();
            }
          } catch {
            return { ok: false, error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: true } };
          }
          active = true;
          interrupted = false;
          processor.recoverFromFailSafe();
          anchorBaseTimeSec = ctx.currentTime;
          return { ok: true, value: undefined };
        },

        anchor(): Result<AudioFrameAnchor, EngineError> {
          if (disposed || ctx.state === 'closed') {
            return { ok: false, error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: false } };
          }
          const deltaSec = Math.max(0, ctx.currentTime - anchorBaseTimeSec);
          const frame = anchorBaseFrame + Math.floor(deltaSec * ctx.sampleRate);
          return {
            ok: true,
            value: Object.freeze({
              frame,
              sampleRate: ctx.sampleRate,
              monotonicMilliseconds: nowMs(),
            }),
          };
        },

        async stageParameters(update: ParameterUpdate, opCtx: OperationContext) {
          if (disposed || !processor) return { ok: false, error: { code: 'invalid-state' } };
          if (ctx.state === 'closed') {
            return { ok: false, error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: false } };
          }
          pendingTransition = update.transition;
          workletNode?.port.postMessage({ type: 'params', params: update.transition.to });
          report({
            type: 'parameters-recorded',
            output: 'audio',
            scope: opCtx.scope,
            sequence: update.sequence,
          });
          return {
            ok: true,
            value: {
              output: 'audio',
              scope: opCtx.scope,
              sequence: update.sequence,
              firstAudioFrame: update.firstAudioFrame,
            },
          };
        },

        async pause() {
          if (disposed) return { ok: false, error: { code: 'invalid-state' } };
          active = false;
          processor?.triggerFailSafeMute();
          workletNode?.port.postMessage({ type: 'silence' });
          try {
            if (ctx.state === 'running') {
              await ctx.suspend();
            }
          } catch {
            return { ok: false, error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: true } };
          }
          return { ok: true, value: undefined };
        },

        silence(): void {
          active = false;
          processor?.triggerFailSafeMute();
          workletNode?.port.postMessage({ type: 'silence' });
        },

        async dispose() {
          if (disposed) return;
          disposed = true;
          active = false;
          processor?.triggerFailSafeMute();
          workletNode?.port.postMessage({ type: 'silence' });
          workletNode?.disconnect();
          workletNode = null;
          processor = null;
          currentParams = null;
          pendingTransition = null;
          activeReport = null;
          activeScope = null;
          try {
            if (ctx.state !== 'closed') {
              await ctx.close();
            }
          } catch {
            // Ошибка закрытия контекста не должна ломать идемпотентный dispose.
          }
        },
      };

      return { ok: true, value: prepared };
    },

    renderQuantumForTest(
      outL: Float32Array,
      outR: Float32Array,
      atSessionSeconds: SessionSeconds,
    ): Result<void, EngineError> {
      if (!processor || !currentParams) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      if (outL.length !== outR.length || outL.length === 0) {
        return { ok: false, error: { code: 'invalid-state' } };
      }

      const tStart = nowMs();
      writeInterpolatedParameters(currentParams, pendingTransition, atSessionSeconds, scratchParams);
      if (pendingTransition && atSessionSeconds >= pendingTransition.at + pendingTransition.duration) {
        currentParams = pendingTransition.to;
        pendingTransition = null;
      }

      const targetGain = active && !interrupted ? AUDIO_LIMITS.maxMasterGain : 0;
      const clean = processor.processBlock(
        outL,
        outR,
        outL.length,
        scratchParams as unknown as SemanticParameters,
        quality.profile(),
        targetGain,
      );

      const elapsed = Math.max(0, nowMs() - tStart);
      lastBlockMs = elapsed;
      quality.recordBlockDuration(elapsed);
      renderedFrames += outL.length;
      renderedBlocks += 1;

      if (!clean && activeReport && activeScope) {
        activeReport({
          type: 'error',
          output: 'audio',
          scope: activeScope,
          error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: true },
        });
      }
      return { ok: true, value: undefined };
    },

    handleInterruption(): void {
      if (interrupted) return;
      interrupted = true;
      interruptions += 1;
      processor?.triggerFailSafeMute();
      workletNode?.port.postMessage({ type: 'silence' });
      if (activeReport && activeScope) {
        activeReport({
          type: 'interruption',
          output: 'audio',
          scope: activeScope,
        });
      }
    },

    async handleResume(): Promise<Result<void, EngineError>> {
      if (ctx.state === 'closed') {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: false } };
      }
      try {
        if (ctx.state !== 'running') {
          await ctx.resume();
        }
      } catch {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'audio', recoverable: true } };
      }
      interrupted = false;
      recoveries += 1;
      if (active) {
        processor?.recoverFromFailSafe();
        workletNode?.port.postMessage({ type: 'gain', value: AUDIO_LIMITS.maxMasterGain });
      }
      return { ok: true, value: undefined };
    },

    setInstrument(instrument: AudioInstrumentId): Result<void, EngineError> {
      if (!isAudioInstrumentId(instrument)) {
        return {
          ok: false,
          error: { code: 'profile-program-unavailable', output: 'audio', programId: String(instrument) },
        };
      }
      selectedInstrument = instrument;
      processor?.setInstrument(instrument);
      workletNode?.port.postMessage({ type: 'instrument', value: instrument });
      return { ok: true, value: undefined };
    },

    telemetry(): AudioTelemetry {
      const lim = processor?.limiterStats() ?? {
        peakAmplitude: 0,
        limiterEngagements: 0,
        failSafeMuted: true,
        faultCount: 0,
      };
      return Object.freeze({
        sampleRate: ctx.sampleRate,
        contextState: ctx.state,
        qualityTier: quality.profile().tier,
        instrument: selectedInstrument,
        renderedFrames,
        renderedBlocks,
        peakAmplitude: lim.peakAmplitude,
        limiterEngagements: lim.limiterEngagements,
        failSafeMuted: lim.failSafeMuted,
        faultCount: lim.faultCount,
        interruptions,
        recoveries,
        lastBlockMs,
        activeNodes: workletNode ? 1 : 0,
      });
    },
  };
}
