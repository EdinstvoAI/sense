export type {
  ProfileId,
  SceneEasing,
  SceneError,
  SceneKeyframeV1,
  SceneV1,
  SemanticContextError,
  SemanticContextV1,
} from './schema.js';
export {
  PROFILE_IDS,
  SCENE_EASINGS,
  SCENE_LIMITS,
  SCENE_SCHEMA_VERSION,
  validateScene,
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
