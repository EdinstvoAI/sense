import { createQualityController } from './quality.js';
import type {
  AdapterNotice,
  CssFallbackSurface,
  EngineError,
  GraphicsBackend,
  GraphicsTelemetry,
  OperationContext,
  ParameterTransition,
  ParameterUpdate,
  PreparedGraphics,
  ProfilePlan,
  Result,
  SemanticParameters,
  SessionSeconds,
  SessionStart,
} from './types.js';

export interface CssFallbackBackendOptions {
  readonly surface: CssFallbackSurface;
  readonly reducedMotion?: boolean;
}

export interface ManagedGraphicsBackend extends GraphicsBackend {
  telemetry(): GraphicsTelemetry;
  handleContextLost(): void;
  handleContextRestored(): Result<void, EngineError>;
}

function lerpParam(from: number, to: number, t: number): number {
  const clamped = t <= 0 ? 0 : t >= 1 ? 1 : t;
  const smooth = clamped * clamped * (3 - 2 * clamped);
  return from + (to - from) * smooth;
}

export function interpolateParametersAt(
  base: SemanticParameters,
  transition: ParameterTransition | null,
  at: SessionSeconds,
): SemanticParameters {
  if (!transition || at < transition.at) return base;
  if (transition.duration <= 0 || at >= transition.at + transition.duration) {
    return transition.to;
  }
  const progress = (at - transition.at) / transition.duration;
  return {
    energy: lerpParam(transition.from.energy, transition.to.energy, progress),
    valence: lerpParam(transition.from.valence, transition.to.valence, progress),
    tension: lerpParam(transition.from.tension, transition.to.tension, progress),
    warmth: lerpParam(transition.from.warmth, transition.to.warmth, progress),
    depth: lerpParam(transition.from.depth, transition.to.depth, progress),
    density: lerpParam(transition.from.density, transition.to.density, progress),
    organic: lerpParam(transition.from.organic, transition.to.organic, progress),
    motion: lerpParam(transition.from.motion, transition.to.motion, progress),
    complexity: lerpParam(transition.from.complexity, transition.to.complexity, progress),
    rhythm: lerpParam(transition.from.rhythm, transition.to.rhythm, progress),
    variation: lerpParam(transition.from.variation, transition.to.variation, progress),
  };
}

/**
 * Облегчённый аварийный CSS-backend при отсутствии WebGL2.
 * Сохраняет семантику 11 параметров, seed и синхронизацию по общей временной модели,
 * но не претендует на эквивалентное WebGL2 визуальное качество (ограничения описаны в docs/GRAPHICS.md).
 */
export function createCssFallbackBackend(options: CssFallbackBackendOptions): ManagedGraphicsBackend {
  const { surface } = options;
  const quality = createQualityController({
    capabilities: {
      webgl2: false,
      maxTextureSize: 0,
      maxFragmentUniformVectors: 0,
      devicePixelRatio: 1,
      reducedMotion: options.reducedMotion === true,
    },
  });

  let drawCalls = 0;
  let skippedFrames = 0;

  return {
    async prepare(
      _plan: ProfilePlan['graphics'],
      _context: OperationContext,
      report: (notice: AdapterNotice<'graphics'>) => void,
    ): Promise<Result<PreparedGraphics, EngineError>> {
      let currentParams: SemanticParameters | null = null;
      let pendingTransition: ParameterTransition | null = null;
      let disposed = false;

      const prepared: PreparedGraphics = {
        output: 'graphics',

        async arm(start: SessionStart, ctx: OperationContext) {
          if (disposed) return { ok: false, error: { code: 'invalid-state' } };
          currentParams = start.initialParameters;
          pendingTransition = null;
          quality.reset();
          return {
            ok: true,
            value: {
              output: 'graphics',
              scope: ctx.scope,
              firstAudioFrame: start.firstAudioFrame,
            },
          };
        },

        async stageParameters(update: ParameterUpdate, ctx: OperationContext) {
          if (disposed) return { ok: false, error: { code: 'invalid-state' } };
          pendingTransition = update.transition;
          report({
            type: 'parameters-recorded',
            output: 'graphics',
            scope: ctx.scope,
            sequence: update.sequence,
          });
          return {
            ok: true,
            value: {
              output: 'graphics',
              scope: ctx.scope,
              sequence: update.sequence,
              firstAudioFrame: update.firstAudioFrame,
            },
          };
        },

        async pause() {
          return { ok: true, value: undefined };
        },

        draw(at: SessionSeconds): Result<void, EngineError> {
          if (disposed || !currentParams) {
            return { ok: false, error: { code: 'invalid-state' } };
          }
          if (!quality.shouldRenderFrame(at)) {
            skippedFrames += 1;
            return { ok: true, value: undefined };
          }

          const p = interpolateParametersAt(currentParams, pendingTransition, at);
          if (pendingTransition && at >= pendingTransition.at + pendingTransition.duration) {
            currentParams = pendingTransition.to;
            pendingTransition = null;
          }

          const hue = Math.round(215 - p.warmth * 195);
          const sat = Math.round(35 + p.energy * 45);
          const light = Math.round(78 - p.depth * 24);
          const pulse = 50 + Math.sin(at * (0.8 + p.rhythm * 2.4)) * (6 + p.motion * 10);
          surface.setStyle(
            'background',
            `radial-gradient(circle at 50% 50%, hsl(${hue} ${sat}% ${light}%) 0%, hsl(${hue} ${Math.max(15, sat - 15)}% 96%) ${pulse.toFixed(1)}%)`,
          );
          drawCalls += 1;
          return { ok: true, value: undefined };
        },

        async dispose() {
          if (disposed) return;
          disposed = true;
          currentParams = null;
          pendingTransition = null;
          surface.clear();
        },
      };

      return { ok: true, value: prepared };
    },

    telemetry(): GraphicsTelemetry {
      const prof = quality.profile();
      return Object.freeze({
        backendKind: 'css-fallback',
        qualityTier: prof.tier,
        resolutionScale: prof.resolutionScale,
        targetFps: prof.targetFps,
        complexityTier: prof.complexityTier,
        activeShaders: 0,
        activeBuffers: 0,
        activeTextures: 0,
        activeVaos: 0,
        drawCalls,
        skippedFrames,
        contextLosses: 0,
        contextRecoveries: 0,
        lastFrameMs: 0,
      });
    },

    handleContextLost(): void {
      // CSS-fallback не имеет GPU-контекста.
    },

    handleContextRestored(): Result<void, EngineError> {
      return { ok: true, value: undefined };
    },
  };
}
