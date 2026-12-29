export type { EngineError, Result, SessionSeconds } from '../../core/src/index.js';
export type { SemanticParameters } from '../../parameters/src/index.js';
export type { ProfilePlan } from '../../profiles/src/index.js';
export type { LayerStackV1, RgbColor, ShapePrimitiveKind, VisualEffectsV1, VisualLayerKind, VisualLayerV1, VisualThemeV1 } from '../../scenes/src/index.js';
export { SHAPE_PRIMITIVE_KINDS, VISUAL_LAYER_KINDS, validateLayerStack, validateVisualEffects, validateVisualTheme } from '../../scenes/src/index.js';

export type {
  DecodedGateWord,
  GatePhase,
  SessionGate,
  SessionGateMode,
} from './gate.js';
export {
  GATE_PHASE,
  MAX_SEQUENCE_32,
  MAX_SEQUENCE_64,
  closeGate,
  createSessionGate,
  decodeGateWord,
  decodeGateWord32,
  encodeGateWord,
  encodeGateWord32,
  isSharedMemory32Supported,
  isSharedMemory64Supported,
  isSharedMemorySupported,
  readGateState,
  tryApplyCandidate,
  tryAuthorizeCandidate,
  tryAuthorizeGate,
  tryCancelCandidate,
  tryStageCandidate,
  tryStartGate,
} from './gate.js';

export type {
  EventBus,
  EventBusOptions,
} from './events.js';
export {
  DEFAULT_MAX_EVENT_CHAIN_DEPTH,
  createEventBus,
} from './events.js';

export type {
  AdapterNotice,
  ArmAcknowledgement,
  AudioBackend,
  AudioFrameAnchor,
  EngineEvent,
  EngineSnapshot,
  GraphicsBackend,
  OperationContext,
  OperationScope,
  OutputBackend,
  OutputKind,
  OutputMessage,
  ParameterAcknowledgement,
  ParameterTransition,
  ParameterUpdate,
  PreparationCancellation,
  PreparedAudio,
  PreparedGraphics,
  PreparedOutput,
  RuntimeClock,
  RuntimeLifecycle,
  RuntimeOptions,
  RuntimeTimeouts,
  SessionStart,
} from './types.js';

export type {
  CoordinatorCapability,
  SyncCoordinator,
} from './coordinator.js';
export {
  createSyncCoordinator,
  evaluateCoordinatorCapability,
  wrapSessionGate,
} from './coordinator.js';

export type {
  AppliedTransition,
  TransitionHistory,
} from './transitions.js';
export {
  DEFAULT_TRANSITION_HISTORY_CAPACITY,
  createTransitionHistory,
} from './transitions.js';

export { createRuntimeLifecycle } from './lifecycle.js';
