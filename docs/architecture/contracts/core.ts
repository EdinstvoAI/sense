export type Result<Value, Failure> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly error: Failure };

export type EngineError =
  | { readonly code: 'invalid-input'; readonly path: string }
  | { readonly code: 'unsupported-version' | 'profile-unavailable' }
  | { readonly code: 'unsupported-device'; readonly reason?: 'shared-memory-unavailable' }
  | { readonly code: 'duplicate-profile' }
  | { readonly code: 'startup-timeout' | 'update-timeout' }
  | { readonly code: 'operation-timeout'; readonly operation: 'prepare' | 'pause' | 'stop' | 'dispose' }
  | { readonly code: 'invalid-state' | 'activation-required' | 'capacity-exceeded' | 'cancelled' }
  | { readonly code: 'subsystem-failed'; readonly subsystem: 'graphics' | 'audio'; readonly recoverable: boolean };

export type EngineState = 'idle' | 'preparing' | 'ready' | 'running' | 'paused'
  | 'interrupted' | 'stopping' | 'stopped' | 'failed' | 'disposed';

// Seconds since the session began, excluding pauses. Never wall-clock time.
export type SessionSeconds = number;

export interface SessionClock {
  readonly revision: number;
  readonly anchorFrame: number;
  readonly anchorPosition: SessionSeconds;
  readonly sampleRate: number;
}
