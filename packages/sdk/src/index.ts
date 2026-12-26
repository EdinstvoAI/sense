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
  SCENE_LIMITS,
  compareSceneSignatures,
  computeSceneStructuralSignature,
  evaluateSceneAt,
  exportScene,
  importScene,
  migrateScene,
  validateScene,
} from '../../scenes/src/index.js';
export type {
  SceneEasing,
  SceneError,
  SceneKeyframeV1,
  SceneStructuralSignature,
  SceneV1,
} from '../../scenes/src/index.js';
