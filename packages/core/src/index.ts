export type {
  EngineCommand,
  EngineError,
  EngineOperationName,
  EngineState,
  SessionClock,
  SessionSeconds,
} from './lifecycle.js';
export {
  ALLOWED_COMMANDS_BY_STATE,
  ALLOWED_STATE_TRANSITIONS,
  ENGINE_STATES,
  canRunCommandInState,
  canTransitionState,
} from './lifecycle.js';

export type {
  AudioTimestampSource,
  DriftThresholds,
  OutputTimestampSample,
} from './timeline.js';
export {
  DEFAULT_DRIFT_THRESHOLDS,
  audioFrameToSessionSeconds,
  isOutputTimestampValid,
  measureSyncDriftMs,
  presentationSessionSeconds,
  sessionSecondsToAudioFrame,
} from './timeline.js';

export type Result<Value, Failure> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly error: Failure };

export type InvalidInput = {
  readonly code: 'invalid-input';
  readonly path: string;
  readonly reason: 'expected-record' | 'missing-field' | 'unexpected-field' | 'invalid-property'
    | 'unreadable-record' | 'expected-number' | 'non-finite' | 'out-of-range'
    | 'invalid-version' | 'unknown-profile' | 'invalid-program-id' | 'expected-function';
};

export type UnsupportedVersion<Path extends string = string> = {
  readonly code: 'unsupported-version';
  readonly path: Path;
  readonly version: number;
};

export type ProfileFailure =
  | { readonly code: 'profile-failed'; readonly phase: 'prepare' }
  | { readonly code: 'profile-failed'; readonly phase: 'sample'; readonly reason: 'invalid-frame' | 'exception' };

export type ProfileProgramUnavailable = {
  readonly code: 'profile-program-unavailable';
  readonly output: 'graphics' | 'audio';
  readonly programId: string;
};

export function invalidInput(path: string, reason: InvalidInput['reason']): Result<never, InvalidInput> {
  return { ok: false, error: { code: 'invalid-input', path, reason } };
}

export function readOwnFields<Key extends string>(
  input: unknown,
  keys: readonly Key[],
  path: string,
  { allowExtra = false }: { readonly allowExtra?: boolean } = {},
): Result<Record<Key, unknown>, InvalidInput> {
  try {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return invalidInput(path, 'expected-record');
    }
    const prototype: unknown = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) return invalidInput(path, 'expected-record');

    if (!allowExtra) {
      const allowed = new Set<PropertyKey>(keys);
      for (const key of Reflect.ownKeys(input)) {
        if (allowed.has(key)) continue;
        const field = typeof key === 'string' ? `[${JSON.stringify(key)}]` : '';
        return invalidInput(path + field, 'unexpected-field');
      }
    }

    const fields = Object.create(null) as Record<Key, unknown>;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor) return invalidInput(`${path}.${key}`, 'missing-field');
      if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
        return invalidInput(`${path}.${key}`, 'invalid-property');
      }
      fields[key] = descriptor.value;
    }
    return { ok: true, value: fields };
  } catch {
    return invalidInput(path, 'unreadable-record');
  }
}
