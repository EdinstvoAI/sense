export type {
  DecodedGateWord,
  GatePhase,
  SessionGate,
} from './gate.js';
export {
  GATE_PHASE,
  closeGate,
  compareExchangeGate,
  createSessionGate,
  decodeGateWord,
  encodeGateWord,
  isSharedMemorySupported,
  readGateState,
  tryAuthorizeGate,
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

export { createRuntimeLifecycle } from './lifecycle.js';
