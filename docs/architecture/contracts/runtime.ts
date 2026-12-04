import type { EngineError, Result, SessionClock, SessionSeconds } from './core.js';
import type { ParameterTransition, SemanticParameters } from './parameters.js';
import type { ProfileId, SceneV1 } from './scenes.js';

export interface ScheduledParameters {
  readonly clockRevision: number;
  readonly sequence: number;
  readonly transition: ParameterTransition;
}

export interface SessionStart {
  readonly clock: SessionClock;
  readonly firstAudioFrame: number;
  readonly initialParameters: SemanticParameters;
}

export interface PreparedOutput {
  // Stage work while output is muted or hidden. An arm by itself never opens the gate.
  arm(start: SessionStart): Promise<Result<void, EngineError>>;
  release(revision: number): Result<void, EngineError>;
  schedule(update: ScheduledParameters): Promise<Result<void, EngineError>>;
  pause(at: SessionSeconds): Promise<Result<void, EngineError>>;
  dispose(): Promise<void>;
}

export interface PreparedGraphics extends PreparedOutput {
  draw(at: SessionSeconds): Result<void, EngineError>;
}

export interface AudioFrameAnchor {
  readonly frame: number;
  readonly sampleRate: number;
  readonly monotonicMilliseconds: number;
}

export type GraphicsBackend = OutputBackend<ProfilePlan['graphics'], PreparedGraphics>;
export type AudioBackend = OutputBackend<ProfilePlan['audio'], PreparedAudio>;

export interface PreparedAudio extends PreparedOutput {
  activate(): Promise<Result<void, EngineError>>;
  anchor(): Result<AudioFrameAnchor, EngineError>;
  silence(): void;
}

export interface OutputBackend<Plan, Output extends PreparedOutput> {
  prepare(plan: Plan, report: (error: EngineError) => void, signal: AbortSignal):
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
