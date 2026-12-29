export type { NormalizationLimits } from './limits.js';
export {
  SDK_LIMITS,
  isPlainRecord,
  normalizeUntrustedRecord,
} from './limits.js';

export type {
  EffectiveOperationalLimits,
  LoadAssessment,
  LoadDiagnostics,
  LoadDiagnosticsOptions,
  LoadStatus,
  QualityLevel,
  QualityPreference,
} from './diagnostics.js';
export { createLoadDiagnostics } from './diagnostics.js';

export type {
  EngineError,
  EngineEvent,
  EngineSnapshot,
  EngineState,
  PublicEngine,
  PublicEngineOptions,
  SessionSeconds,
} from './sdk.js';
export {
  createPublicEngine,
  getActiveEngineInstancesCount,
} from './sdk.js';

export {
  BACKGROUND_LAYER_IDS,
  DEFAULT_SCENE_COMPOSITION,
  DEFAULT_THEME_CONTRAST,
  DEFAULT_THEME_GRAIN,
  DEFAULT_VISUAL_EFFECTS,
  INSTRUMENT_IDS,
  LAYER_STACK_SCHEMA_VERSION,
  MOTIF_LAYER_IDS,
  OPTICS_LAYER_IDS,
  SCENE_LIMITS,
  SHAPE_PRIMITIVE_KINDS,
  VISUAL_EFFECTS_SCHEMA_VERSION,
  VISUAL_LAYER_KINDS,
  VISUAL_THEME_SCHEMA_VERSION,
  compareSceneSignatures,
  computeSceneStructuralSignature,
  createLayerStack,
  createVisualEffects,
  createVisualTheme,
  evaluateSceneAt,
  exportScene,
  importScene,
  migrateScene,
  validateLayerStack,
  validateScene,
  validateSceneComposition,
  validateVisualEffects,
  validateVisualTheme,
} from '../../scenes/src/index.js';
export type {
  BackgroundLayerId,
  ColorInput,
  InstrumentId,
  LayerStackV1,
  MotifLayerId,
  OpticsLayerId,
  RgbColor,
  SceneCompositionV1,
  SceneEasing,
  SceneError,
  SceneKeyframeV1,
  SceneStructuralSignature,
  SceneV1,
  ShapePrimitiveKind,
  VisualEffectsInput,
  VisualEffectsV1,
  VisualLayerInput,
  VisualLayerKind,
  VisualLayerV1,
  VisualThemeInput,
  VisualThemeV1,
} from '../../scenes/src/index.js';
