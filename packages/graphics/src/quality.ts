import { GRAPHICS_LIMITS } from './types.js';
import type {
  GraphicsCapabilities,
  QualityProfile,
  QualityTier,
  SessionSeconds,
  WebGL2LikeContext,
} from './types.js';

export interface QualityControllerOptions {
  readonly capabilities: GraphicsCapabilities;
  readonly degradeAfterFrames?: number;
  readonly recoverAfterFrames?: number;
}

export interface QualityController {
  profile(): QualityProfile;
  shouldRenderFrame(atSeconds: SessionSeconds): boolean;
  recordFrameDuration(frameMs: number): QualityProfile;
  reset(): void;
}

export function probeGraphicsCapabilities(
  gl: WebGL2LikeContext | null,
  options: { readonly devicePixelRatio?: number; readonly reducedMotion?: boolean } = {},
): GraphicsCapabilities {
  const dprRaw = options.devicePixelRatio ?? 1;
  const devicePixelRatio = Number.isFinite(dprRaw) && dprRaw > 0
    ? Math.min(Math.max(dprRaw, GRAPHICS_LIMITS.minResolutionScale), GRAPHICS_LIMITS.maxResolutionScale)
    : 1;
  const reducedMotion = options.reducedMotion === true;

  if (!gl || gl.isContextLost()) {
    return Object.freeze({
      webgl2: false,
      maxTextureSize: 0,
      maxFragmentUniformVectors: 0,
      devicePixelRatio,
      reducedMotion,
    });
  }

  const maxTexRaw = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const maxUniRaw = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS);
  const maxTextureSize = typeof maxTexRaw === 'number' && Number.isFinite(maxTexRaw) ? maxTexRaw : 2048;
  const maxFragmentUniformVectors = typeof maxUniRaw === 'number' && Number.isFinite(maxUniRaw) ? maxUniRaw : 64;

  return Object.freeze({
    webgl2: true,
    maxTextureSize,
    maxFragmentUniformVectors,
    devicePixelRatio,
    reducedMotion,
  });
}

function buildQualityProfile(tier: QualityTier, dpr: number, reducedMotion: boolean): QualityProfile {
  if (tier === 'fallback-css') {
    return Object.freeze({
      tier,
      resolutionScale: 1,
      targetFps: reducedMotion ? 15 : 30,
      complexityTier: 0,
    });
  }
  if (tier === 'low') {
    return Object.freeze({
      tier,
      resolutionScale: GRAPHICS_LIMITS.minResolutionScale,
      targetFps: 30,
      complexityTier: 0,
    });
  }
  if (tier === 'medium') {
    return Object.freeze({
      tier,
      resolutionScale: Math.min(1, dpr),
      targetFps: reducedMotion ? 30 : 60,
      complexityTier: 1,
    });
  }
  return Object.freeze({
    tier: 'high',
    resolutionScale: Math.min(1.5, Math.max(1, dpr)),
    targetFps: reducedMotion ? 30 : 60,
    complexityTier: 2,
  });
}

const TIER_ORDER: readonly QualityTier[] = Object.freeze(['high', 'medium', 'low'] as const);

/**
 * Контроллер ступенчатой адаптации качества (сложность шейдера → разрешение → FPS)
 * с гистерезисом и встроенным планировщиком кадров (render scheduler).
 */
export function createQualityController(options: QualityControllerOptions): QualityController {
  const { capabilities } = options;
  const degradeAfter = Math.max(1, Math.floor(options.degradeAfterFrames ?? 6));
  const recoverAfter = Math.max(1, Math.floor(options.recoverAfterFrames ?? 24));

  const initialTierIndex = !capabilities.webgl2
    ? -1
    : capabilities.maxTextureSize < 2048 || capabilities.maxFragmentUniformVectors < 64
      ? 1
      : 0;

  let tierIndex = initialTierIndex;
  let consecutiveHeavy = 0;
  let consecutiveHealthy = 0;
  let lastRenderedAt: SessionSeconds = Number.NEGATIVE_INFINITY;

  function currentProfile(): QualityProfile {
    if (tierIndex < 0) {
      return buildQualityProfile('fallback-css', capabilities.devicePixelRatio, capabilities.reducedMotion);
    }
    return buildQualityProfile(TIER_ORDER[tierIndex], capabilities.devicePixelRatio, capabilities.reducedMotion);
  }

  return {
    profile: currentProfile,

    shouldRenderFrame(atSeconds: SessionSeconds): boolean {
      if (!Number.isFinite(atSeconds) || atSeconds < 0) return false;
      const prof = currentProfile();
      const minStep = 1 / prof.targetFps;
      // Допуск 10% для исключения джиттера requestAnimationFrame.
      if (atSeconds - lastRenderedAt + 1e-6 < minStep * 0.9) {
        return false;
      }
      lastRenderedAt = atSeconds;
      return true;
    },

    recordFrameDuration(frameMs: number): QualityProfile {
      if (tierIndex < 0) return currentProfile();
      const prof = currentProfile();
      const budgetMs = 1000 / prof.targetFps;
      const safeMs = Number.isFinite(frameMs) && frameMs >= 0 ? frameMs : budgetMs * 2;

      if (safeMs > budgetMs * 1.15) {
        consecutiveHeavy += 1;
        consecutiveHealthy = 0;
        if (consecutiveHeavy >= degradeAfter && tierIndex < TIER_ORDER.length - 1) {
          tierIndex += 1;
          consecutiveHeavy = 0;
        }
      } else if (safeMs < budgetMs * 0.75) {
        consecutiveHealthy += 1;
        consecutiveHeavy = 0;
        if (consecutiveHealthy >= recoverAfter && tierIndex > initialTierIndex) {
          tierIndex -= 1;
          consecutiveHealthy = 0;
        }
      }
      return currentProfile();
    },

    reset(): void {
      tierIndex = initialTierIndex;
      consecutiveHeavy = 0;
      consecutiveHealthy = 0;
      lastRenderedAt = Number.NEGATIVE_INFINITY;
    },
  };
}
