export type {
  CssFallbackSurface,
  GraphicsBackendKind,
  GraphicsCapabilities,
  GraphicsTelemetry,
  LayerStackV1,
  QualityProfile,
  QualityTier,
  RgbColor,
  ShapePrimitiveKind,
  VisualBackgroundId,
  VisualComposition,
  VisualEffectsV1,
  VisualLayerKind,
  VisualLayerV1,
  VisualMotifId,
  VisualOpticsId,
  VisualThemeV1,
  WebGL2LikeContext,
} from './types.js';
export {
  DEFAULT_VISUAL_COMPOSITION,
  GRAPHICS_LIMITS,
  VISUAL_BACKGROUND_IDS,
  VISUAL_MOTIF_IDS,
  VISUAL_OPTICS_IDS,
} from './types.js';

export type {
  CompiledShaderProgram,
  ShaderManager,
  TrustedShaderSource,
  VisualStyleInput,
} from './shaders.js';
export {
  FOUNDATION_SHADER_ID,
  FOUNDATION_UNIFORMS,
  FOUNDATION_VERTEX_GLSL,
  TRUSTED_SHADER_CATALOG,
  createShaderManager,
  createStyleCatalog,
  defineVisualStyle,
  isTrustedShaderProgram,
} from './shaders.js';

export type {
  ResourceCounts,
  ResourceManager,
} from './resources.js';
export { createResourceManager } from './resources.js';

export type {
  QualityController,
  QualityControllerOptions,
} from './quality.js';
export {
  createQualityController,
  probeGraphicsCapabilities,
} from './quality.js';

export type {
  CssFallbackBackendOptions,
  ManagedGraphicsBackend,
} from './fallback.js';
export {
  createCssFallbackBackend,
  interpolateParametersAt,
} from './fallback.js';

export type { GraphicsBackendOptions } from './backend.js';
export { createGraphicsBackend } from './backend.js';
