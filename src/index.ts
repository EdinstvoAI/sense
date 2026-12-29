// Единая точка входа пакета @edinstvo/sense (SDK + графика + звук + сцены + профили + параметры + рантайм + ядро).
export * from '../packages/sdk/src/index.js';
export * from '../packages/graphics/src/index.js';
export * from '../packages/audio/src/index.js';
export * from '../packages/profiles/src/index.js';
export * from '../packages/parameters/src/index.js';
export * from '../packages/runtime/src/index.js';
export {
  ALLOWED_COMMANDS_BY_STATE,
  ALLOWED_STATE_TRANSITIONS,
  DEFAULT_DRIFT_THRESHOLDS,
  ENGINE_STATES,
  audioFrameToSessionSeconds,
  canRunCommandInState,
  canTransitionState,
  invalidInput,
  isOutputTimestampValid,
  measureSyncDriftMs,
  presentationSessionSeconds,
  readOwnFields,
  sessionSecondsToAudioFrame,
} from '../packages/core/src/index.js';
export type {
  AudioTimestampSource,
  DriftThresholds,
  EngineCommand,
  EngineOperationName,
  InvalidInput,
  OutputTimestampSample,
  ProfileFailure,
  ProfileProgramUnavailable,
  SessionClock,
  UnsupportedVersion,
} from '../packages/core/src/index.js';
