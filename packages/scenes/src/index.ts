export type {
  BackgroundLayerId,
  ColorInput,
  InstrumentId,
  MotifLayerId,
  OpticsLayerId,
  ProfileId,
  RgbColor,
  SceneCompositionV1,
  SceneEasing,
  SceneError,
  SceneKeyframeV1,
  SceneV1,
  SemanticContextError,
  SemanticContextV1,
  VisualThemeInput,
  VisualThemeV1,
} from './schema.js';
export {
  BACKGROUND_LAYER_IDS,
  DEFAULT_SCENE_COMPOSITION,
  DEFAULT_THEME_CONTRAST,
  DEFAULT_THEME_GRAIN,
  INSTRUMENT_IDS,
  MOTIF_LAYER_IDS,
  OPTICS_LAYER_IDS,
  PROFILE_IDS,
  SCENE_EASINGS,
  SCENE_LIMITS,
  SCENE_SCHEMA_VERSION,
  VISUAL_THEME_SCHEMA_VERSION,
  createVisualTheme,
  validateScene,
  validateSceneComposition,
  validateSemanticContext,
  validateVisualTheme,
} from './schema.js';

export { migrateScene } from './migrations.js';

export {
  exportScene,
  importScene,
  utf8ByteLength,
} from './serialization.js';

export type { SceneStructuralSignature } from './evaluator.js';
export {
  applySceneEasing,
  compareSceneSignatures,
  computeSceneStructuralSignature,
  createSeededRng,
  evaluateSceneAt,
} from './evaluator.js';
