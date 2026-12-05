import type { EngineError, Result, SessionClock, SessionSeconds } from './core.js';
import type { ParameterTransition, SemanticParameters } from './parameters.js';
import type { ProfileId, SceneV1 } from './scenes.js';

export interface ParameterUpdate {
  readonly clockRevision: number;
  readonly sequence: number;
  readonly firstAudioFrame: number;
  readonly transition: ParameterTransition;
  // A separate Int32 cell per update: pending=0, authorized=1, applied=2, cancelled=3.
  readonly gate: SharedArrayBuffer;
}

export interface ParameterAcknowledgement<Output extends 'audio' | 'graphics'> {
  readonly output: Output;
  readonly clockRevision: number;
  readonly sequence: number;
  readonly firstAudioFrame: number;
}

export interface SessionStart {
  readonly clock: SessionClock;
  readonly firstAudioFrame: number;
  readonly initialParameters: SemanticParameters;
  // A fresh shared cell per clock revision. Its state is read and written only via Atomics.
  readonly gate: StartGate;
}

// The Int32 at index 0 stores pending=0, authorized=1, started=2, cancelled=3, interrupted=4.
// Only started permits output. Cancelled and interrupted are terminal for this revision.
export interface StartGate {
  readonly buffer: SharedArrayBuffer;
}

export interface ArmAcknowledgement<Output extends 'audio' | 'graphics'> {
  readonly output: Output;
  readonly revision: number;
  readonly firstAudioFrame: number;
}

export interface PreparedOutput<Output extends 'audio' | 'graphics'> {
  // Audio acknowledges only after the worklet has installed the plan and the gate.
  arm(start: SessionStart): Promise<Result<ArmAcknowledgement<Output>, EngineError>>;
  // Stage a candidate without changing the current transition. Audio ACK comes from the worklet.
  stageParameters(update: ParameterUpdate): Promise<Result<ParameterAcknowledgement<Output>, EngineError>>;
  pause(at: SessionSeconds): Promise<Result<void, EngineError>>;
  dispose(): Promise<void>;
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
  activate(): Promise<Result<void, EngineError>>;
  anchor(): Result<AudioFrameAnchor, EngineError>;
  silence(): void;
}

export interface PreparationCancellation {
  readonly aborted: boolean;
  onAbort(listener: () => void): () => void;
}

export interface OutputBackend<Plan, Output extends PreparedOutput<'audio' | 'graphics'>> {
  prepare(plan: Plan, report: (error: EngineError) => void, cancellation: PreparationCancellation):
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
