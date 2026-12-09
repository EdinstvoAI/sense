import type { InvalidInput, ProfileFailure, ProfileProgramUnavailable, UnsupportedVersion } from './index.js';

export const ENGINE_STATES = Object.freeze([
  'idle',
  'preparing',
  'ready',
  'running',
  'paused',
  'interrupted',
  'stopping',
  'stopped',
  'failed',
  'disposed',
] as const);

export type EngineState = typeof ENGINE_STATES[number];

export type EngineOperationName = 'prepare' | 'pause' | 'stop' | 'dispose';

export type EngineCommand =
  | 'prepare'
  | 'start'
  | 'pause'
  | 'resume'
  | 'stop'
  | 'dispose'
  | 'updateParameters';

export type EngineError =
  | InvalidInput
  | UnsupportedVersion
  | { readonly code: 'profile-unavailable' }
  | ProfileFailure
  | ProfileProgramUnavailable
  | { readonly code: 'unsupported-device'; readonly reason?: 'shared-memory-unavailable' }
  | { readonly code: 'duplicate-profile' }
  | { readonly code: 'startup-timeout' | 'update-timeout' }
  | { readonly code: 'operation-timeout'; readonly operation: EngineOperationName }
  | { readonly code: 'invalid-state' | 'activation-required' | 'capacity-exceeded' | 'cancelled' }
  | { readonly code: 'subsystem-failed'; readonly subsystem: 'graphics' | 'audio'; readonly recoverable: boolean };

// Секунды от начала сессии, исключая паузы. Никогда не настенное время.
export type SessionSeconds = number;

export interface SessionClock {
  readonly revision: number;
  readonly anchorFrame: number;
  readonly anchorPosition: SessionSeconds;
  readonly sampleRate: number;
}

export const ALLOWED_STATE_TRANSITIONS: Readonly<Record<EngineState, readonly EngineState[]>> = Object.freeze({
  idle: Object.freeze(['preparing', 'disposed'] as const),
  preparing: Object.freeze(['ready', 'stopping', 'stopped', 'failed', 'disposed'] as const),
  ready: Object.freeze(['running', 'stopping', 'failed', 'disposed'] as const),
  running: Object.freeze(['paused', 'interrupted', 'stopping', 'failed', 'disposed'] as const),
  paused: Object.freeze(['running', 'interrupted', 'stopping', 'failed', 'disposed'] as const),
  interrupted: Object.freeze(['running', 'stopping', 'failed', 'disposed'] as const),
  stopping: Object.freeze(['stopped', 'failed', 'disposed'] as const),
  stopped: Object.freeze(['preparing', 'disposed'] as const),
  failed: Object.freeze(['preparing', 'stopping', 'disposed'] as const),
  disposed: Object.freeze([] as const),
});

export const ALLOWED_COMMANDS_BY_STATE: Readonly<Record<EngineState, readonly EngineCommand[]>> = Object.freeze({
  idle: Object.freeze(['prepare', 'dispose'] as const),
  preparing: Object.freeze(['stop', 'dispose'] as const),
  ready: Object.freeze(['start', 'stop', 'dispose', 'updateParameters'] as const),
  running: Object.freeze(['pause', 'stop', 'dispose', 'updateParameters'] as const),
  paused: Object.freeze(['resume', 'stop', 'dispose', 'updateParameters'] as const),
  interrupted: Object.freeze(['resume', 'stop', 'dispose'] as const),
  stopping: Object.freeze(['dispose'] as const),
  stopped: Object.freeze(['prepare', 'dispose'] as const),
  failed: Object.freeze(['prepare', 'stop', 'dispose'] as const),
  disposed: Object.freeze(['dispose'] as const),
});

export function canTransitionState(from: EngineState, to: EngineState): boolean {
  return ALLOWED_STATE_TRANSITIONS[from].includes(to);
}

export function canRunCommandInState(state: EngineState, command: EngineCommand): boolean {
  return ALLOWED_COMMANDS_BY_STATE[state].includes(command);
}
