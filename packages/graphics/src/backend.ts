import { createCssFallbackBackend, interpolateParametersAt } from './fallback.js';
import type { ManagedGraphicsBackend } from './fallback.js';
import { createQualityController, probeGraphicsCapabilities } from './quality.js';
import { createResourceManager } from './resources.js';
import { FOUNDATION_SHADER_ID, TRUSTED_SHADER_CATALOG, createShaderManager } from './shaders.js';
import type { CompiledShaderProgram, TrustedShaderSource } from './shaders.js';
import type {
  AdapterNotice,
  CssFallbackSurface,
  EngineError,
  GraphicsTelemetry,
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
  WebGL2LikeContext,
} from './types.js';

export interface GraphicsBackendOptions {
  readonly gl: WebGL2LikeContext | null;
  readonly width?: number;
  readonly height?: number;
  readonly devicePixelRatio?: number;
  readonly reducedMotion?: boolean;
  readonly cssFallbackSurface?: CssFallbackSurface;
  readonly shaderCatalog?: Readonly<Record<string, TrustedShaderSource>>;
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
      });
    }
    return {
      async prepare() {
        return { ok: false, error: { code: 'unsupported-device' } };
      },
      telemetry(): GraphicsTelemetry {
        return Object.freeze({
          backendKind: 'webgl2',
          qualityTier: 'low',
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
  const shaderManager = createShaderManager(ctxGl, options.shaderCatalog ?? TRUSTED_SHADER_CATALOG);
  const resourceManager = createResourceManager(ctxGl);
  const quality = createQualityController({
    capabilities,
    degradeAfterFrames: options.degradeAfterFrames,
    recoverAfterFrames: options.recoverAfterFrames,
  });
  const nowMs = options.nowMs ?? (() => 0);

  const logicalWidth = Math.max(1, Math.floor(options.width ?? 640));
  const logicalHeight = Math.max(1, Math.floor(options.height ?? 360));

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
          gl.clearColor(0.97, 0.97, 0.99, 1.0);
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

    telemetry(): GraphicsTelemetry {
      const prof = quality.profile();
      const resCounts = resourceManager.counts();
      return Object.freeze({
        backendKind: 'webgl2',
        qualityTier: prof.tier,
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
