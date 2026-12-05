import type { InvalidInput, ProfileFailure, ProfileProgramUnavailable, UnsupportedVersion } from '../../../packages/core/src/index.js';
export type { Result } from '../../../packages/core/src/index.js';

export type EngineError =
  | InvalidInput
  | UnsupportedVersion
  | { readonly code: 'profile-unavailable' }
  | ProfileFailure
  | ProfileProgramUnavailable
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
