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
  INSTRUMENT_IDS,
  MOTIF_LAYER_IDS,
  OPTICS_LAYER_IDS,
  SCENE_LIMITS,
  VISUAL_THEME_SCHEMA_VERSION,
  compareSceneSignatures,
  computeSceneStructuralSignature,
  createVisualTheme,
  evaluateSceneAt,
  exportScene,
  importScene,
  migrateScene,
  validateScene,
  validateSceneComposition,
  validateVisualTheme,
} from '../../scenes/src/index.js';
export type {
  BackgroundLayerId,
  ColorInput,
  InstrumentId,
  MotifLayerId,
  OpticsLayerId,
  RgbColor,
  SceneCompositionV1,
  SceneEasing,
  SceneError,
  SceneKeyframeV1,
  SceneStructuralSignature,
  SceneV1,
  VisualThemeInput,
  VisualThemeV1,
} from '../../scenes/src/index.js';
