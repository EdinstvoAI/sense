import { SHAPE_PRIMITIVE_KINDS, VISUAL_LAYER_KINDS } from '../../runtime/src/index.js';
import { createCssFallbackBackend, interpolateParametersAt, resolveVisualComposition } from './fallback.js';
import type { ManagedGraphicsBackend } from './fallback.js';
import { createQualityController, probeGraphicsCapabilities } from './quality.js';
import { createResourceManager } from './resources.js';
import { FOUNDATION_SHADER_ID, TRUSTED_SHADER_CATALOG, createShaderManager, createStyleCatalog } from './shaders.js';
import type { CompiledShaderProgram, TrustedShaderSource } from './shaders.js';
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
  GraphicsTelemetry,
  LayerStackV1,
  OperationContext,
  OperationScope,
  ParameterTransition,
  ParameterUpdate,
  PreparedGraphics,
  ProfilePlan,
  Result,
  SemanticParameters,
  SessionSeconds,
  SessionStart,
  VisualComposition,
  VisualEffectsV1,
  VisualThemeV1,
  WebGL2LikeContext,
} from './types.js';

export interface GraphicsBackendOptions {
  readonly gl: WebGL2LikeContext | null;
  readonly width?: number;
  readonly height?: number;
  readonly devicePixelRatio?: number;
  readonly reducedMotion?: boolean;
  readonly composition?: Partial<VisualComposition>;
  readonly cssFallbackSurface?: CssFallbackSurface;
  readonly shaderCatalog?: Readonly<Record<string, TrustedShaderSource>>;
  /** Дополнительные кастомные визуальные стилистики, созданные через defineVisualStyle(). */
  readonly styles?: readonly TrustedShaderSource[];
  readonly nowMs?: () => number;
  readonly degradeAfterFrames?: number;
  readonly recoverAfterFrames?: number;
}

const FULLSCREEN_QUAD_VERTS = new Float32Array([
  -1, -1,
  1, -1,
  -1, 1,
  -1, 1,
  1, -1,
  1, 1,
]);

const QUAD_VAO_KEY = 'sense.quad.vao';
const QUAD_VBO_KEY = 'sense.quad.vbo';

/**
 * Создаёт графический backend Sense Engine:
 * - при наличии WebGL2 — полноценный GPU-backend с менеджерами шейдеров и ресурсов,
 *   ступенчатой адаптацией качества и восстановлением контекста;
 * - при отсутствии WebGL2 и наличии cssFallbackSurface — облегчённый CSS-fallback;
 * - при отсутствии обоих — безопасный отказ unsupported-device без утечки ресурсов.
 */
export function createGraphicsBackend(options: GraphicsBackendOptions): ManagedGraphicsBackend {
  const { gl, cssFallbackSurface } = options;

  if (!gl) {
    if (cssFallbackSurface) {
      return createCssFallbackBackend({
        surface: cssFallbackSurface,
        reducedMotion: options.reducedMotion,
        composition: options.composition,
      });
    }
    const fallbackCompRes = resolveVisualComposition(DEFAULT_VISUAL_COMPOSITION, options.composition);
    const fallbackComp = fallbackCompRes.ok ? fallbackCompRes.value : DEFAULT_VISUAL_COMPOSITION;
    return {
      async prepare() {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
      telemetry(): GraphicsTelemetry {
        return Object.freeze({
          backendKind: 'webgl2',
          qualityTier: 'low',
          composition: fallbackComp,
          viewportWidth: Math.max(1, Math.floor(options.width ?? 640)),
          viewportHeight: Math.max(1, Math.floor(options.height ?? 360)),
          resolutionScale: 0.5,
          targetFps: 30,
          complexityTier: 0,
          activeShaders: 0,
          activeBuffers: 0,
          activeTextures: 0,
          activeVaos: 0,
          drawCalls: 0,
          skippedFrames: 0,
          contextLosses: 0,
          contextRecoveries: 0,
          lastFrameMs: 0,
        });
      },
      setComposition(): Result<void, EngineError> {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
      setTheme(): Result<void, EngineError> {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
      setEffects(): Result<void, EngineError> {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
      setLayers(): Result<void, EngineError> {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
      setStyle(): Result<void, EngineError> {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
      setViewport(): Result<void, EngineError> {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
      handleContextLost(): void {},
      handleContextRestored(): Result<void, EngineError> {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
    };
  }

  const ctxGl: WebGL2LikeContext = gl;
  const capabilities = probeGraphicsCapabilities(ctxGl, {
    devicePixelRatio: options.devicePixelRatio,
    reducedMotion: options.reducedMotion,
  });
  const resolvedCatalog = (() => {
    if (options.shaderCatalog) return options.shaderCatalog;
    if (options.styles && options.styles.length > 0) {
      const built = createStyleCatalog(options.styles);
      if (built.ok) return built.value;
    }
    return TRUSTED_SHADER_CATALOG;
  })();
  const shaderManager = createShaderManager(ctxGl, resolvedCatalog);
  const resourceManager = createResourceManager(ctxGl);
  const quality = createQualityController({
    capabilities,
    degradeAfterFrames: options.degradeAfterFrames,
    recoverAfterFrames: options.recoverAfterFrames,
  });
  const nowMs = options.nowMs ?? (() => 0);

  let logicalWidth = Math.max(1, Math.floor(options.width ?? 640));
  let logicalHeight = Math.max(1, Math.floor(options.height ?? 360));

  let composition: VisualComposition = (() => {
    const init = resolveVisualComposition(DEFAULT_VISUAL_COMPOSITION, options.composition);
    return init.ok ? init.value : DEFAULT_VISUAL_COMPOSITION;
  })();
  let activeProgramId: string | null = null;
  let activeCompiled: CompiledShaderProgram | null = null;
  let activeVao: unknown = null;
  let activeReport: ((notice: AdapterNotice<'graphics'>) => void) | null = null;
  let activeScope: OperationScope | null = null;
  let contextLost = ctxGl.isContextLost();

  let drawCalls = 0;
  let skippedFrames = 0;
  let contextLosses = 0;
  let contextRecoveries = 0;
  let lastFrameMs = 0;

  function setupQuadGeometry(): Result<unknown, EngineError> {
    const vaoRes = resourceManager.acquireVao(QUAD_VAO_KEY);
    if (!vaoRes.ok) return vaoRes;
    const vboRes = resourceManager.acquireBuffer(QUAD_VBO_KEY, FULLSCREEN_QUAD_VERTS);
    if (!vboRes.ok) {
      resourceManager.releaseVao(QUAD_VAO_KEY);
      return vboRes;
    }
    ctxGl.bindVertexArray(vaoRes.value);
    ctxGl.bindBuffer(ctxGl.ARRAY_BUFFER, vboRes.value);
    ctxGl.enableVertexAttribArray(0);
    ctxGl.vertexAttribPointer(0, 2, ctxGl.FLOAT, false, 0, 0);
    ctxGl.bindVertexArray(null);
    return { ok: true, value: vaoRes.value };
  }

  function rebuildPipeline(programId: string): Result<void, EngineError> {
    const compiled = shaderManager.precompile(programId);
    if (!compiled.ok) return compiled;
    const quad = setupQuadGeometry();
    if (!quad.ok) return quad;
    activeProgramId = programId;
    activeCompiled = compiled.value;
    activeVao = quad.value;
    return { ok: true, value: undefined };
  }

  return {
    async prepare(
      plan: ProfilePlan['graphics'],
      context: OperationContext,
      report: (notice: AdapterNotice<'graphics'>) => void,
    ): Promise<Result<PreparedGraphics, EngineError>> {
      if (context.cancellation.aborted) {
        return { ok: false, error: { code: 'cancelled' } };
      }
      if (contextLost || gl.isContextLost()) {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }

      const programId = plan.programId || FOUNDATION_SHADER_ID;
      if (!shaderManager.hasTrustedProgram(programId)) {
        return {
          ok: false,
          error: { code: 'profile-program-unavailable', output: 'graphics', programId },
        };
      }

      const built = rebuildPipeline(programId);
      if (!built.ok) {
        shaderManager.disposeAll();
        resourceManager.disposeAll();
        return built;
      }

      activeReport = report;
      activeScope = context.scope;

      let currentParams: SemanticParameters | null = null;
      let pendingTransition: ParameterTransition | null = null;
      let currentSeed = 0;
      let disposed = false;

      const prepared: PreparedGraphics = {
        output: 'graphics',

        async arm(start: SessionStart, ctx: OperationContext) {
          if (disposed) return { ok: false, error: { code: 'invalid-state' } };
          if (contextLost || gl.isContextLost()) {
            return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
          }
          activeScope = ctx.scope;
          currentParams = start.initialParameters;
          pendingTransition = null;
          currentSeed = start.profile.graphics.seed;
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
          if (contextLost || gl.isContextLost()) {
            return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
          }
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
          if (contextLost || gl.isContextLost() || !activeCompiled || !activeVao) {
            return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
          }
          if (!quality.shouldRenderFrame(at)) {
            skippedFrames += 1;
            return { ok: true, value: undefined };
          }

          const tStart = nowMs();
          const p = interpolateParametersAt(currentParams, pendingTransition, at);
          if (pendingTransition && at >= pendingTransition.at + pendingTransition.duration) {
            currentParams = pendingTransition.to;
            pendingTransition = null;
          }

          const prof = quality.profile();
          const renderW = Math.max(1, Math.round(logicalWidth * prof.resolutionScale));
          const renderH = Math.max(1, Math.round(logicalHeight * prof.resolutionScale));

          gl.viewport(0, 0, renderW, renderH);
          const clearSurface = composition.theme ? composition.theme.surface : ([0.97, 0.97, 0.99] as const);
          gl.clearColor(clearSurface[0], clearSurface[1], clearSurface[2], 1.0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.useProgram(activeCompiled.program);

          const u = activeCompiled.uniforms;
          gl.uniform1f(u.u_time, at);
          gl.uniform1f(u.u_seed, currentSeed);
          gl.uniform1f(u.u_complexity, prof.complexityTier);
          gl.uniform2f(u.u_resolution, renderW, renderH);
          gl.uniform4f(u.u_sem0, p.energy, p.valence, p.tension, p.warmth);
          gl.uniform4f(u.u_sem1, p.depth, p.density, p.organic, p.motion);
          gl.uniform4f(u.u_sem2, p.complexity, p.rhythm, p.variation, 0);
          if (u.u_layers !== undefined && u.u_layers !== null) {
            const bgIdx = Math.max(0, VISUAL_BACKGROUND_IDS.indexOf(composition.background));
            const motifIdx = Math.max(0, VISUAL_MOTIF_IDS.indexOf(composition.motif));
            const opticsIdx = Math.max(0, VISUAL_OPTICS_IDS.indexOf(composition.optics));
            gl.uniform4f(u.u_layers, bgIdx, motifIdx, opticsIdx, composition.motifCount);
          }
          if (u.u_themeSurface !== undefined && u.u_themeSurface !== null) {
            const th = composition.theme;
            const colorBlendVal = composition.effects ? composition.effects.colorBlend : 0.0;
            if (th) {
              gl.uniform4f(u.u_themeSurface, th.surface[0], th.surface[1], th.surface[2], 1.0);
              gl.uniform4f(u.u_themePrimary, th.primary[0], th.primary[1], th.primary[2], th.grain);
              gl.uniform4f(u.u_themeSecondary, th.secondary[0], th.secondary[1], th.secondary[2], th.contrast);
              gl.uniform4f(u.u_themeHighlight, th.highlight[0], th.highlight[1], th.highlight[2], colorBlendVal);
              gl.uniform4f(u.u_themeShadow, th.shadow[0], th.shadow[1], th.shadow[2], 0.0);
            } else {
              gl.uniform4f(u.u_themeSurface, 0.0, 0.0, 0.0, 0.0);
              gl.uniform4f(u.u_themePrimary, 0.0, 0.0, 0.0, 0.35);
              gl.uniform4f(u.u_themeSecondary, 0.0, 0.0, 0.0, 0.55);
              gl.uniform4f(u.u_themeHighlight, 0.0, 0.0, 0.0, colorBlendVal);
              gl.uniform4f(u.u_themeShadow, 0.0, 0.0, 0.0, 0.0);
            }
          }
          if (u.u_effects0 !== undefined && u.u_effects0 !== null) {
            const ef = composition.effects;
            const ls = composition.layers;
            const layerCount = ls ? ls.layers.length : 0;
            if (ef) {
              gl.uniform4f(u.u_effects0, ef.grain, ef.bloom, ef.soften, ef.glass);
              gl.uniform4f(u.u_effects1, ef.starlight, ef.vignette, 1.0, layerCount);
            } else {
              gl.uniform4f(u.u_effects0, 0.38, 0.32, 0.35, 0.0);
              gl.uniform4f(u.u_effects1, 0.0, 0.12, 0.0, layerCount);
            }
            if (ls && layerCount > 0) {
              for (let i = 0; i < layerCount; i += 1) {
                const layer = ls.layers[i]!;
                const kindIdx = Math.max(0, VISUAL_LAYER_KINDS.indexOf(layer.kind));
                const shapeIdx = layer.shape ? Math.max(0, SHAPE_PRIMITIVE_KINDS.indexOf(layer.shape)) : 0;
                const posLoc = u[`u_layerPos[${i}]`];
                const optLoc = u[`u_layerOpt[${i}]`];
                const colALoc = u[`u_layerColA[${i}]`];
                const colBLoc = u[`u_layerColB[${i}]`];
                if (posLoc !== undefined && posLoc !== null) {
                  gl.uniform4f(posLoc, layer.x, layer.y, layer.scaleX, layer.scaleY);
                }
                if (optLoc !== undefined && optLoc !== null) {
                  gl.uniform4f(optLoc, kindIdx * 16 + shapeIdx, layer.angle, layer.blur, layer.glow);
                }
                if (colALoc !== undefined && colALoc !== null) {
                  gl.uniform4f(colALoc, layer.colorA[0], layer.colorA[1], layer.colorA[2], layer.opacity);
                }
                if (colBLoc !== undefined && colBLoc !== null) {
                  gl.uniform4f(colBLoc, layer.colorB[0], layer.colorB[1], layer.colorB[2], layer.symmetry);
                }
              }
            }
          }

          gl.bindVertexArray(activeVao);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
          gl.bindVertexArray(null);

          const elapsed = Math.max(0, nowMs() - tStart);
          lastFrameMs = elapsed;
          quality.recordFrameDuration(elapsed);
          drawCalls += 1;
          return { ok: true, value: undefined };
        },

        async dispose() {
          if (disposed) return;
          disposed = true;
          currentParams = null;
          pendingTransition = null;
          activeProgramId = null;
          activeCompiled = null;
          activeVao = null;
          activeReport = null;
          activeScope = null;
          shaderManager.disposeAll();
          resourceManager.disposeAll();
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

    setStyle(styleId: string): Result<void, EngineError> {
      if (!shaderManager.hasTrustedProgram(styleId)) {
        return { ok: false, error: { code: 'profile-program-unavailable', output: 'graphics', programId: styleId } };
      }
      if (contextLost || ctxGl.isContextLost()) {
        activeProgramId = styleId;
        return { ok: true, value: undefined };
      }
      const compiled = shaderManager.precompile(styleId);
      if (!compiled.ok) return compiled;
      activeProgramId = styleId;
      activeCompiled = compiled.value;
      return { ok: true, value: undefined };
    },

    setViewport(width: number, height: number): Result<void, EngineError> {
      if (
        typeof width !== 'number' || typeof height !== 'number'
        || !Number.isFinite(width) || !Number.isFinite(height)
        || width < 1 || height < 1 || width > 16_384 || height > 16_384
      ) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      logicalWidth = Math.floor(width);
      logicalHeight = Math.floor(height);
      return { ok: true, value: undefined };
    },

    telemetry(): GraphicsTelemetry {
      const prof = quality.profile();
      const resCounts = resourceManager.counts();
      return Object.freeze({
        backendKind: 'webgl2',
        qualityTier: prof.tier,
        composition,
        viewportWidth: logicalWidth,
        viewportHeight: logicalHeight,
        resolutionScale: prof.resolutionScale,
        targetFps: prof.targetFps,
        complexityTier: prof.complexityTier,
        activeShaders: shaderManager.activeCount(),
        activeBuffers: resCounts.buffers,
        activeTextures: resCounts.textures,
        activeVaos: resCounts.vaos,
        drawCalls,
        skippedFrames,
        contextLosses,
        contextRecoveries,
        lastFrameMs,
      });
    },

    handleContextLost(): void {
      if (contextLost) return;
      contextLost = true;
      contextLosses += 1;
      activeCompiled = null;
      activeVao = null;
      shaderManager.invalidateOnContextLost();
      resourceManager.invalidateOnContextLost();
      if (activeReport && activeScope) {
        activeReport({
          type: 'interruption',
          output: 'graphics',
          scope: activeScope,
        });
      }
    },

    handleContextRestored(): Result<void, EngineError> {
      if (gl.isContextLost()) {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }
      contextLost = false;
      if (activeProgramId) {
        const rebuilt = rebuildPipeline(activeProgramId);
        if (!rebuilt.ok) return rebuilt;
      }
      contextRecoveries += 1;
      return { ok: true, value: undefined };
    },
  };
}
