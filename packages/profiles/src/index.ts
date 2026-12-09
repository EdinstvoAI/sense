import { invalidInput } from '../../core/src/index.js';
import type { InvalidInput, ProfileFailure, ProfileProgramUnavailable, Result } from '../../core/src/index.js';
import type { SemanticParameters } from '../../parameters/src/index.js';
import { PROFILE_IDS } from '../../scenes/src/index.js';
import type { ProfileId, SceneV1 } from '../../scenes/src/index.js';
import { freezeSpatialFrame, validSpatialFrame } from './spatial.js';
import type { SpatialFrame } from './spatial.js';

export type { Position3, SpatialFeature, SpatialFrame } from './spatial.js';
export type {
  AudioProfileTargets,
  GraphicsProfileTargets,
  MutableAudioTargets,
  MutableGraphicsTargets,
  ProfileMatrixEvaluation,
} from './matrix.js';
export {
  PROFILE_VARIATION_SPECS,
  evaluateProfileMatrix,
  writeProfileTargets,
} from './matrix.js';

export interface ProfileSample {
  readonly sessionSeconds: number;
  readonly seed: number;
  readonly effective: SemanticParameters;
  readonly phases?: Readonly<Record<string, number>>;
}

export interface ProfileDefinition {
  readonly id: ProfileId;
  readonly revision: number;
  readonly programs: { readonly graphics: string; readonly audio: string };
  readonly sample: (input: ProfileSample) => SpatialFrame;
}

// План содержит данные и передаётся адаптерам без функций.
export interface ProfilePlan {
  readonly id: ProfileId;
  readonly revision: number;
  readonly spatialSeed: number;
  readonly graphics: { readonly programId: string; readonly seed: number };
  readonly audio: { readonly programId: string; readonly seed: number };
}

export type ProfileRegistrationError = InvalidInput | { readonly code: 'duplicate-profile' };
export type ProfileResolutionError = { readonly code: 'profile-unavailable' };
export type ProfilePlanError = ProfileResolutionError | ProfileFailure | ProfileProgramUnavailable;

export interface ProgramAvailability {
  readonly graphics: (id: string) => boolean;
  readonly audio: (id: string) => boolean;
}

export type RegisteredProfile = Omit<ProfileDefinition, 'sample'> & {
  sample(input: ProfileSample): Result<SpatialFrame, ProfileFailure>;
};

export interface ProfileRegistry {
  register(definition: ProfileDefinition): Result<void, ProfileRegistrationError>;
  resolve(id: ProfileId): Result<RegisteredProfile, ProfileResolutionError>;
  plan(scene: SceneV1): Result<ProfilePlan, ProfilePlanError>;
}

export function deriveSeed(seed: number, label: string): number {
  let value = (seed ^ 0x811c9dc5) >>> 0;
  for (let index = 0; index < label.length; index += 1) {
    value = Math.imul(value ^ label.charCodeAt(index), 0x01000193) >>> 0;
  }
  return value;
}

export function interpolate(from: number, to: number, progress: number): number {
  if (progress <= 0) return from;
  if (progress >= 1) return to;
  const smooth = progress * progress * (3 - 2 * progress);
  return from + (to - from) * smooth;
}

const programIdentifier = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

export function createProfileRegistry(available: ProgramAvailability): ProfileRegistry {
  const definitions = new Map<ProfileId, RegisteredProfile>();

  function resolve(id: ProfileId): Result<RegisteredProfile, ProfileResolutionError> {
    const definition = definitions.get(id);
    if (!definition) return { ok: false, error: { code: 'profile-unavailable' } };
    return { ok: true, value: definition };
  }

  return {
    register(definition) {
      try {
        if (!definition || typeof definition !== 'object') return invalidInput('$', 'expected-record');
        const { id, revision, programs, sample } = definition;
        if (!PROFILE_IDS.includes(id)) return invalidInput('$.id', 'unknown-profile');
        if (!Number.isSafeInteger(revision) || revision < 1) return invalidInput('$.revision', 'invalid-version');
        if (definitions.has(id)) return { ok: false, error: { code: 'duplicate-profile' } };
        if (!programs || typeof programs !== 'object') return invalidInput('$.programs', 'expected-record');
        const handles = Object.freeze({ graphics: programs.graphics, audio: programs.audio });
        for (const output of ['graphics', 'audio'] as const) {
          const handle = handles[output];
          if (typeof handle !== 'string' || handle.length > 128 || handle !== handle.trim() || !programIdentifier.test(handle)) {
            return invalidInput(`$.programs.${output}`, 'invalid-program-id');
          }
        }
        if (typeof sample !== 'function') return invalidInput('$.sample', 'expected-function');
        const registered: RegisteredProfile = {
          id, revision, programs: handles,
          sample(input) {
            try {
              const frame = sample(input);
              if (validSpatialFrame(frame)) return { ok: true, value: freezeSpatialFrame(frame) };
            } catch {
              return { ok: false, error: { code: 'profile-failed', phase: 'sample', reason: 'exception' } };
            }
            return { ok: false, error: { code: 'profile-failed', phase: 'sample', reason: 'invalid-frame' } };
          },
        };
        definitions.set(id, Object.freeze(registered));
        return { ok: true, value: undefined };
      } catch {
        return invalidInput('$', 'unreadable-record');
      }
    },
    resolve,
    plan(scene) {
      const result = resolve(scene.context.profile);
      if (!result.ok) return result;
      const { id, revision, programs } = result.value;
      try {
        for (const output of ['graphics', 'audio'] as const) {
          const programId = programs[output];
          if (!available[output](programId)) {
            return { ok: false, error: { code: 'profile-program-unavailable', output, programId } };
          }
        }
      } catch {
        return { ok: false, error: { code: 'profile-failed', phase: 'prepare' } };
      }
      const label = `${id}/${revision}`;
      return {
        ok: true,
        value: Object.freeze({
          id,
          revision,
          spatialSeed: deriveSeed(scene.seed, `${label}/space`),
          graphics: Object.freeze({ programId: programs.graphics, seed: deriveSeed(scene.seed, `${label}/graphics`) }),
          audio: Object.freeze({ programId: programs.audio, seed: deriveSeed(scene.seed, `${label}/audio`) }),
        }),
      };
    },
  };
}
