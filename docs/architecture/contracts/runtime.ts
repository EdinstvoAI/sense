import type { EngineError, Result, SessionClock, SessionSeconds } from './core.js';
import type { ParameterTransition, SemanticParameters } from './parameters.js';
import type { ProfileId, SceneV1 } from './scenes.js';

export type OutputKind = 'audio' | 'graphics';

export interface OperationScope {
  readonly generation: number;
  readonly operationId: number;
  readonly clockRevision: number | null;
}

export interface OperationContext {
  readonly scope: OperationScope;
  readonly deadlineMilliseconds: number;
  readonly cancellation: PreparationCancellation;
}

export interface OutputMessage<Output extends OutputKind> {
  readonly output: Output;
  readonly scope: OperationScope;
}

export type AdapterNotice<Output extends OutputKind> = OutputMessage<Output> & (
  | { readonly type: 'error'; readonly error: EngineError }
  | { readonly type: 'interruption' }
  | { readonly type: 'parameters-recorded'; readonly sequence: number }
);

export interface ParameterUpdate {
  readonly sequence: number;
  readonly firstAudioFrame: number;
  readonly transition: ParameterTransition;
}

export interface ParameterAcknowledgement<Output extends OutputKind> extends OutputMessage<Output> {
  readonly sequence: number;
  readonly firstAudioFrame: number;
}

export interface SessionStart {
  readonly clock: SessionClock;
  readonly firstAudioFrame: number;
  readonly initialParameters: SemanticParameters;
  // A fresh shared cell per clock revision. Its state is read and written only via Atomics.
  readonly gate: SessionGate;
}

// The same BigUint64Array cell controls launch, shutdown and update commits for this revision.
export interface SessionGate {
  readonly buffer: SharedArrayBuffer;
}

export interface ArmAcknowledgement<Output extends OutputKind> extends OutputMessage<Output> {
  readonly firstAudioFrame: number;
}

export interface PreparedOutput<Output extends OutputKind> {
  readonly output: Output;
  // Audio acknowledges only after the worklet has installed the plan and the gate.
  arm(start: SessionStart, context: OperationContext): Promise<Result<ArmAcknowledgement<Output>, EngineError>>;
  // Stage a candidate without changing the current transition. Audio ACK comes from the worklet.
  stageParameters(update: ParameterUpdate, context: OperationContext):
    Promise<Result<ParameterAcknowledgement<Output>, EngineError>>;
  pause(at: SessionSeconds, context: OperationContext): Promise<Result<void, EngineError>>;
  dispose(context: OperationContext): Promise<void>;
}

export interface PreparedGraphics extends PreparedOutput<'graphics'> {
  draw(at: SessionSeconds): Result<void, EngineError>;
}

export interface AudioFrameAnchor {
  readonly frame: number;
  readonly sampleRate: number;
  readonly monotonicMilliseconds: number;
}

export type GraphicsBackend = OutputBackend<ProfilePlan['graphics'], PreparedGraphics>;
export type AudioBackend = OutputBackend<ProfilePlan['audio'], PreparedAudio>;

export interface PreparedAudio extends PreparedOutput<'audio'> {
  activate(context: OperationContext): Promise<Result<void, EngineError>>;
  anchor(): Result<AudioFrameAnchor, EngineError>;
  silence(): void;
}

export interface PreparationCancellation {
  readonly aborted: boolean;
  onAbort(listener: () => void): () => void;
}

export interface OutputBackend<Plan, Output extends PreparedOutput<OutputKind>> {
  prepare(plan: Plan, context: OperationContext, report: (notice: AdapterNotice<Output['output']>) => void):
    Promise<Result<Output, EngineError>>;
}

// IDs refer to modules bundled by the SDK. Neither comes from scene input.
export interface ProfilePlan {
  readonly graphics: { readonly programId: string; readonly seed: number };
  readonly audio: { readonly programId: string; readonly seed: number };
}

export interface ProfileDefinition {
  readonly id: ProfileId;
  readonly revision: number;
  plan(scene: SceneV1): Result<ProfilePlan, EngineError>;
}

export interface ProfileRegistry {
  register(definition: ProfileDefinition): Result<void, EngineError>;
  resolve(id: ProfileId): Result<ProfileDefinition, EngineError>;
}
