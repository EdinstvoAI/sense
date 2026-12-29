export type {
  BackgroundLayerId,
  InstrumentId,
  MotifLayerId,
  OpticsLayerId,
  ProfileId,
  SceneCompositionV1,
  SceneEasing,
  SceneError,
  SceneKeyframeV1,
  SceneV1,
  SemanticContextError,
  SemanticContextV1,
} from './schema.js';
export {
  BACKGROUND_LAYER_IDS,
  DEFAULT_SCENE_COMPOSITION,
  INSTRUMENT_IDS,
  MOTIF_LAYER_IDS,
  OPTICS_LAYER_IDS,
  PROFILE_IDS,
  SCENE_EASINGS,
  SCENE_LIMITS,
  SCENE_SCHEMA_VERSION,
  validateScene,
  validateSceneComposition,
  validateSemanticContext,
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
