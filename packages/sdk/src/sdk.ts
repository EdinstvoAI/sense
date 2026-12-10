import { invalidInput } from '../../core/src/index.js';
import type { EngineError, EngineState, Result, SessionSeconds } from '../../core/src/index.js';
import { validateSemanticParameters } from '../../parameters/src/index.js';
import type { SemanticParameters } from '../../parameters/src/index.js';
import type { ProfileRegistry } from '../../profiles/src/index.js';
import { createRuntimeLifecycle } from '../../runtime/src/index.js';
import type {
  AudioBackend,
  EngineEvent,
  EngineSnapshot,
  GraphicsBackend,
  RuntimeClock,
  RuntimeTimeouts,
  SessionGate,
} from '../../runtime/src/index.js';
import { createLoadDiagnostics } from './diagnostics.js';
import type { LoadAssessment, LoadDiagnosticsOptions } from './diagnostics.js';
import { SDK_LIMITS, isPlainRecord, normalizeUntrustedRecord } from './limits.js';

export type QualityPreference = 'adaptive' | 'low' | 'high';

export interface PublicEngineOptions {
  readonly quality?: QualityPreference;
  readonly volume?: number;
  readonly registry: ProfileRegistry;
  readonly graphics: GraphicsBackend;
  readonly audio: AudioBackend;
  readonly clock: RuntimeClock;
  readonly timeouts?: RuntimeTimeouts;
  readonly diagnostics?: LoadDiagnosticsOptions;
  readonly maxInstances?: number;
  readonly minPrepareIntervalMs?: number;
  readonly maxEventChainDepth?: number;
  readonly onListenerError?: (error: unknown) => void;
  readonly onRecursionLimit?: (limit: number) => void;
  readonly createGate?: () => SessionGate | null;
}

export interface PublicEngine {
  prepare(input?: unknown): Promise<Result<void, EngineError>>;
  start(): Promise<Result<void, EngineError>>;
  pause(): Promise<Result<void, EngineError>>;
  resume(): Promise<Result<void, EngineError>>;
  stop(): Promise<Result<void, EngineError>>;
  dispose(): Promise<Result<void, EngineError>>;
  updateParameters(parameters: unknown): Promise<Result<void, EngineError>>;
  handleHostInterruption(source?: 'host' | 'graphics' | 'audio'): void;
  reportFrameMetric(frameMs: number, dropped?: boolean): LoadAssessment;
  reportAudioMetric(overBudget: boolean): LoadAssessment;
  diagnostics(): LoadAssessment;
  snapshot(): EngineSnapshot;
  subscribe(listener: (event: EngineEvent) => void): () => void;
}

const VALID_QUALITIES = new Set<string>(['adaptive', 'low', 'high']);
let activeInstancesCount = 0;

export function getActiveEngineInstancesCount(): number {
  return activeInstancesCount;
}

function readOwnDataField(record: Record<string, unknown>, key: string): Result<unknown, EngineError> {
  if (!Object.hasOwn(record, key)) return { ok: true, value: undefined };
  const desc = Object.getOwnPropertyDescriptor(record, key);
  if (!desc || !desc.enumerable || !Object.hasOwn(desc, 'value')) {
    return invalidInput(`$.${key}`, 'invalid-property');
  }
  return { ok: true, value: desc.value };
}

function validateTechnicalOptions(input: unknown): Result<{
  readonly quality: QualityPreference;
  readonly volume: number;
  readonly maxInstances: number;
  readonly minPrepareIntervalMs: number;
  readonly options: PublicEngineOptions;
}, EngineError> {
  try {
    if (!isPlainRecord(input, true)) {
      return invalidInput('$', 'expected-record');
    }

    const qualityField = readOwnDataField(input, 'quality');
    if (!qualityField.ok) return qualityField;
    const quality = qualityField.value === undefined ? 'adaptive' : qualityField.value;
    if (typeof quality !== 'string' || !VALID_QUALITIES.has(quality)) {
      return invalidInput('$.quality', 'invalid-property');
    }

    const volumeField = readOwnDataField(input, 'volume');
    if (!volumeField.ok) return volumeField;
    const volume = volumeField.value === undefined ? 1 : volumeField.value;
    if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 1) {
      return invalidInput('$.volume', 'out-of-range');
    }

    const maxInstancesField = readOwnDataField(input, 'maxInstances');
    if (!maxInstancesField.ok) return maxInstancesField;
    const maxInstances = maxInstancesField.value === undefined ? SDK_LIMITS.maxInstances : maxInstancesField.value;
    // Пользовательская настройка может только ужесточать глобальный предел SDK_LIMITS.maxInstances.
    if (
      typeof maxInstances !== 'number'
      || !Number.isInteger(maxInstances)
      || maxInstances < 1
      || maxInstances > SDK_LIMITS.maxInstances
    ) {
      return invalidInput('$.maxInstances', 'out-of-range');
    }

    const minPrepareField = readOwnDataField(input, 'minPrepareIntervalMs');
    if (!minPrepareField.ok) return minPrepareField;
    const minPrepareIntervalMs = minPrepareField.value === undefined ? SDK_LIMITS.minPrepareIntervalMs : minPrepareField.value;
    if (typeof minPrepareIntervalMs !== 'number' || !Number.isFinite(minPrepareIntervalMs) || minPrepareIntervalMs < 0) {
      return invalidInput('$.minPrepareIntervalMs', 'out-of-range');
    }

    const registryField = readOwnDataField(input, 'registry');
    if (!registryField.ok) return registryField;
    const graphicsField = readOwnDataField(input, 'graphics');
    if (!graphicsField.ok) return graphicsField;
    const audioField = readOwnDataField(input, 'audio');
    if (!audioField.ok) return audioField;
    const clockField = readOwnDataField(input, 'clock');
    if (!clockField.ok) return clockField;

    if (!registryField.value || !graphicsField.value || !audioField.value || !clockField.value) {
      return invalidInput('$', 'missing-field');
    }

    const timeoutsField = readOwnDataField(input, 'timeouts');
    if (!timeoutsField.ok) return timeoutsField;
    const diagnosticsField = readOwnDataField(input, 'diagnostics');
    if (!diagnosticsField.ok) return diagnosticsField;
    const maxChainField = readOwnDataField(input, 'maxEventChainDepth');
    if (!maxChainField.ok) return maxChainField;
    const onListenerErrorField = readOwnDataField(input, 'onListenerError');
    if (!onListenerErrorField.ok) return onListenerErrorField;
    const onRecursionLimitField = readOwnDataField(input, 'onRecursionLimit');
    if (!onRecursionLimitField.ok) return onRecursionLimitField;
    const createGateField = readOwnDataField(input, 'createGate');
    if (!createGateField.ok) return createGateField;

    const copiedOptions: PublicEngineOptions = {
      quality: quality as QualityPreference,
      volume,
      maxInstances,
      minPrepareIntervalMs,
      registry: registryField.value as ProfileRegistry,
      graphics: graphicsField.value as GraphicsBackend,
      audio: audioField.value as AudioBackend,
      clock: clockField.value as RuntimeClock,
      timeouts: timeoutsField.value as RuntimeTimeouts | undefined,
      diagnostics: diagnosticsField.value as LoadDiagnosticsOptions | undefined,
      maxEventChainDepth: maxChainField.value as number | undefined,
      onListenerError: onListenerErrorField.value as ((error: unknown) => void) | undefined,
      onRecursionLimit: onRecursionLimitField.value as ((limit: number) => void) | undefined,
      createGate: createGateField.value as (() => SessionGate | null) | undefined,
    };

    return {
      ok: true,
      value: {
        quality: quality as QualityPreference,
        volume,
        maxInstances,
        minPrepareIntervalMs,
        options: copiedOptions,
      },
    };
  } catch {
    return invalidInput('$', 'unreadable-record');
  }
}

interface PendingCoalescedUpdate {
  readonly parameters: SemanticParameters;
  readonly resolve: (result: Result<void, EngineError>) => void;
}

/**
 * Создаёт защищённый экземпляр публичного SDK Sense Engine:
 * - валидирует технические настройки и соблюдает лимит активных экземпляров,
 * - нормализует и глубоко копирует недоверенный вход (включая cross-realm) до первого await,
 * - объединяет (coalescing) частые updateParameters и ограничивает частоту prepare,
 * - предоставляет косвенную диагностику нагрузки с гистерезисом.
 */
export function createPublicEngine(inputOptions: PublicEngineOptions): Result<PublicEngine, EngineError> {
  const checked = validateTechnicalOptions(inputOptions);
  if (!checked.ok) return checked;

  const { options, maxInstances, minPrepareIntervalMs } = checked.value;
  if (activeInstancesCount >= maxInstances) {
    return { ok: false, error: { code: 'capacity-exceeded' } };
  }

  const runtime = createRuntimeLifecycle({
    registry: options.registry,
    graphics: options.graphics,
    audio: options.audio,
    clock: options.clock,
    timeouts: options.timeouts,
    maxEventChainDepth: options.maxEventChainDepth,
    onListenerError: options.onListenerError,
    onRecursionLimit: options.onRecursionLimit,
    createGate: options.createGate,
  });
  const diagnostics = createLoadDiagnostics(options.diagnostics);

  activeInstancesCount += 1;
  let slotReleased = false;
  let lastPrepareAtMs = Number.NEGATIVE_INFINITY;
  let updateInFlight = false;
  let pendingUpdate: PendingCoalescedUpdate | null = null;

  function releaseInstanceSlot(): void {
    if (slotReleased) return;
    slotReleased = true;
    activeInstancesCount = Math.max(0, activeInstancesCount - 1);
  }

  function cancelPendingUpdate(): void {
    if (!pendingUpdate) return;
    const dropped = pendingUpdate;
    pendingUpdate = null;
    dropped.resolve({ ok: false, error: { code: 'cancelled' } });
  }

  function pumpUpdate(parameters: SemanticParameters): Promise<Result<void, EngineError>> {
    updateInFlight = true;
    return runtime.updateParameters(parameters).finally(() => {
      updateInFlight = false;
      const next = pendingUpdate;
      if (!next) return;
      pendingUpdate = null;
      void pumpUpdate(next.parameters).then(
        next.resolve,
        () => next.resolve({ ok: false, error: { code: 'cancelled' } }),
      );
    });
  }

  const engine: PublicEngine = Object.freeze({
    prepare(input?: unknown): Promise<Result<void, EngineError>> {
      cancelPendingUpdate();
      if (runtime.snapshot().state === 'disposed') {
        return runtime.prepare(undefined);
      }
      const now = options.clock.now();
      if (!Number.isFinite(now) || now - lastPrepareAtMs < minPrepareIntervalMs) {
        return Promise.resolve({ ok: false, error: { code: 'capacity-exceeded' } });
      }
      if (input !== undefined) {
        const normalized = normalizeUntrustedRecord(input, '$');
        if (!normalized.ok) return Promise.resolve(normalized);
        lastPrepareAtMs = now;
        return runtime.prepare(normalized.value);
      }
      lastPrepareAtMs = now;
      return runtime.prepare(undefined);
    },

    start() {
      return runtime.start();
    },

    pause() {
      cancelPendingUpdate();
      return runtime.pause();
    },

    resume() {
      return runtime.resume();
    },

    stop() {
      cancelPendingUpdate();
      diagnostics.reset();
      return runtime.stop();
    },

    dispose() {
      cancelPendingUpdate();
      diagnostics.reset();
      return runtime.dispose().finally(() => {
        releaseInstanceSlot();
      });
    },

    updateParameters(input: unknown): Promise<Result<void, EngineError>> {
      if (runtime.snapshot().state === 'disposed') {
        return Promise.resolve({ ok: false, error: { code: 'invalid-state' } });
      }
      // Синхронно нормализуем и валидируем вход до постановки в очередь / coalescing.
      const normalized = normalizeUntrustedRecord(input, '$');
      if (!normalized.ok) return Promise.resolve(normalized);
      const validated = validateSemanticParameters(normalized.value);
      if (!validated.ok) return Promise.resolve(validated);

      if (runtime.snapshot().state !== 'running') {
        return runtime.updateParameters(validated.value);
      }
      if (!updateInFlight) {
        return pumpUpdate(validated.value);
      }
      // Объединение (coalescing): предыдущий ожидающий запрос отменяется, остаётся последний.
      cancelPendingUpdate();
      return new Promise((resolve) => {
        pendingUpdate = { parameters: validated.value, resolve };
      });
    },

    handleHostInterruption(source?: 'host' | 'graphics' | 'audio') {
      cancelPendingUpdate();
      runtime.handleHostInterruption(source);
    },

    reportFrameMetric(frameMs: number, dropped?: boolean): LoadAssessment {
      return diagnostics.recordFrame(frameMs, dropped);
    },

    reportAudioMetric(overBudget: boolean): LoadAssessment {
      return diagnostics.recordAudioBlock(overBudget);
    },

    diagnostics(): LoadAssessment {
      return diagnostics.assessment();
    },

    snapshot(): EngineSnapshot {
      return runtime.snapshot();
    },

    subscribe(listener: (event: EngineEvent) => void) {
      return runtime.subscribe(listener);
    },
  });

  return { ok: true, value: engine };
}

export type { EngineError, EngineEvent, EngineSnapshot, EngineState, SessionSeconds };
