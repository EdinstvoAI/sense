import { validateLayerStack, validateVisualEffects, validateVisualTheme } from '../../runtime/src/index.js';
import { createQualityController } from './quality.js';
import {
  DEFAULT_VISUAL_COMPOSITION,
  VISUAL_BACKGROUND_IDS,
  VISUAL_MOTIF_IDS,
  VISUAL_OPTICS_IDS,
} from './types.js';
import type {
  AdapterNotice,
  CssFallbackSurface,
  EngineError,
  GraphicsBackend,
  GraphicsTelemetry,
  LayerStackV1,
  OperationContext,
  ParameterTransition,
  ParameterUpdate,
  PreparedGraphics,
  ProfilePlan,
  Result,
  RgbColor,
  SemanticParameters,
  SessionSeconds,
  SessionStart,
  VisualBackgroundId,
  VisualComposition,
  VisualEffectsV1,
  VisualMotifId,
  VisualOpticsId,
  VisualThemeV1,
} from './types.js';

export interface CssFallbackBackendOptions {
  readonly surface: CssFallbackSurface;
  readonly reducedMotion?: boolean;
  readonly composition?: Partial<VisualComposition>;
}

export interface ManagedGraphicsBackend extends GraphicsBackend {
  telemetry(): GraphicsTelemetry;
  setComposition(composition: Partial<VisualComposition>): Result<void, EngineError>;
  setTheme(theme: VisualThemeV1 | null): Result<void, EngineError>;
  setEffects(effects: VisualEffectsV1 | null): Result<void, EngineError>;
  setLayers(layers: LayerStackV1 | null): Result<void, EngineError>;
  setStyle(styleId: string): Result<void, EngineError>;
  setViewport(width: number, height: number, devicePixelRatio?: number): Result<void, EngineError>;
  handleContextLost(): void;
  handleContextRestored(): Result<void, EngineError>;
}

function rgbToCss(rgb: RgbColor): string {
  const r = Math.round(rgb[0] * 255);
  const g = Math.round(rgb[1] * 255);
  const b = Math.round(rgb[2] * 255);
  return `rgb(${r} ${g} ${b})`;
}

export function resolveVisualComposition(
  current: VisualComposition,
  patch?: Partial<VisualComposition>,
): Result<VisualComposition, EngineError> {
  if (!patch) return { ok: true, value: current };
  let background: VisualBackgroundId = current.background;
  let motif: VisualMotifId = current.motif;
  let optics: VisualOpticsId = current.optics;
  let motifCount: number = current.motifCount;
  let theme: VisualThemeV1 | undefined = current.theme ?? undefined;
  let effects: VisualEffectsV1 | undefined = current.effects ?? undefined;
  let layers: LayerStackV1 | undefined = current.layers ?? undefined;

  if (patch.background !== undefined) {
    const found = VISUAL_BACKGROUND_IDS.find((id) => id === patch.background);
    if (!found) {
      return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: String(patch.background) } };
    }
    background = found;
  }
  if (patch.motif !== undefined) {
    const found = VISUAL_MOTIF_IDS.find((id) => id === patch.motif);
    if (!found) {
      return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: String(patch.motif) } };
    }
    motif = found;
  }
  if (patch.optics !== undefined) {
    const found = VISUAL_OPTICS_IDS.find((id) => id === patch.optics);
    if (!found) {
      return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: String(patch.optics) } };
    }
    optics = found;
  }
  if (patch.motifCount !== undefined) {
    if (
      typeof patch.motifCount !== 'number'
      || !Number.isInteger(patch.motifCount)
      || patch.motifCount < 1
      || patch.motifCount > 5
    ) {
      return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: `motifCount:${String(patch.motifCount)}` } };
    }
    motifCount = patch.motifCount;
  }
  if (patch.theme !== undefined) {
    if (patch.theme === null) {
      theme = undefined;
    } else {
      const validated = validateVisualTheme(patch.theme, '$.composition.theme');
      if (!validated.ok) {
        return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: `theme:${validated.error.reason}` } };
      }
      theme = validated.value;
    }
  }
  if (patch.effects !== undefined) {
    if (patch.effects === null) {
      effects = undefined;
    } else {
      const validated = validateVisualEffects(patch.effects, '$.composition.effects');
      if (!validated.ok) {
        return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: `effects:${validated.error.reason}` } };
      }
      effects = validated.value;
    }
  }
  if (patch.layers !== undefined) {
    if (patch.layers === null) {
      layers = undefined;
    } else {
      const validated = validateLayerStack(patch.layers, '$.composition.layers');
      if (!validated.ok) {
        return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: `layers:${validated.error.reason}` } };
      }
      layers = validated.value;
    }
  }
  return {
    ok: true,
    value: Object.freeze({
      background,
      motif,
      optics,
      motifCount,
      ...(theme !== undefined ? { theme } : {}),
      ...(effects !== undefined ? { effects } : {}),
      ...(layers !== undefined ? { layers } : {}),
    }),
  };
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

  let composition: VisualComposition = (() => {
    const init = resolveVisualComposition(DEFAULT_VISUAL_COMPOSITION, options.composition);
    return init.ok ? init.value : DEFAULT_VISUAL_COMPOSITION;
  })();
  let viewportWidth = 640;
  let viewportHeight = 360;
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

          const pulse = 50 + Math.sin(at * (0.8 + p.rhythm * 2.4)) * (6 + p.motion * 10);
          if (composition.theme) {
            const t = composition.theme;
            surface.setStyle(
              'background',
              `radial-gradient(circle at 50% 50%, ${rgbToCss(t.highlight)} 0%, ${rgbToCss(t.primary)} ${(pulse * 0.55).toFixed(1)}%, ${rgbToCss(t.secondary)} ${pulse.toFixed(1)}%, ${rgbToCss(t.surface)} 100%)`,
            );
          } else {
            const hue = Math.round(215 - p.warmth * 195);
            const sat = Math.round(35 + p.energy * 45);
            const light = Math.round(78 - p.depth * 24);
            surface.setStyle(
              'background',
              `radial-gradient(circle at 50% 50%, hsl(${hue} ${sat}% ${light}%) 0%, hsl(${hue} ${Math.max(15, sat - 15)}% 96%) ${pulse.toFixed(1)}%)`,
            );
          }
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

    setComposition(patch: Partial<VisualComposition>): Result<void, EngineError> {
      const next = resolveVisualComposition(composition, patch);
      if (!next.ok) return next;
      composition = next.value;
      return { ok: true, value: undefined };
    },

    setTheme(theme: VisualThemeV1 | null): Result<void, EngineError> {
      const next = resolveVisualComposition(composition, { theme });
      if (!next.ok) return next;
      composition = next.value;
      return { ok: true, value: undefined };
    },

    setEffects(effects: VisualEffectsV1 | null): Result<void, EngineError> {
      const next = resolveVisualComposition(composition, { effects });
      if (!next.ok) return next;
      composition = next.value;
      return { ok: true, value: undefined };
    },

    setLayers(layers: LayerStackV1 | null): Result<void, EngineError> {
      const next = resolveVisualComposition(composition, { layers });
      if (!next.ok) return next;
      composition = next.value;
      return { ok: true, value: undefined };
    },

    setStyle(): Result<void, EngineError> {
      // CSS-fallback не исполняет пользовательские GLSL-стилистики.
      return { ok: false, error: { code: 'unsupported-device' } };
    },

    setViewport(width: number, height: number): Result<void, EngineError> {
      if (
        typeof width !== 'number' || typeof height !== 'number'
        || !Number.isFinite(width) || !Number.isFinite(height)
        || width < 1 || height < 1 || width > 16_384 || height > 16_384
      ) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      viewportWidth = Math.floor(width);
      viewportHeight = Math.floor(height);
      return { ok: true, value: undefined };
    },

    telemetry(): GraphicsTelemetry {
      const prof = quality.profile();
      return Object.freeze({
        backendKind: 'css-fallback',
        qualityTier: prof.tier,
        composition,
        viewportWidth,
        viewportHeight,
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
