import { invalidInput } from '../../core/src/index.js';
import type { InvalidInput, Result } from '../../core/src/index.js';
import type { SemanticParameters } from '../../parameters/src/index.js';
import { PROFILE_IDS } from '../../scenes/src/index.js';
import type { ProfileId, SceneV1 } from '../../scenes/src/index.js';

export interface ProfileSample {
  readonly sessionSeconds: number;
  readonly seed: number;
  readonly effective: SemanticParameters;
}

// Координаты центра [-1, 1], остальные безразмерные значения [0, 1].
export interface SpatialFrame {
  readonly centerX: number;
  readonly centerY: number;
  readonly spread: number;
  readonly depth: number;
  readonly activity: number;
  readonly pulse: number;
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

export interface ProfileRegistry {
  register(definition: ProfileDefinition): Result<void, ProfileRegistrationError>;
  resolve(id: ProfileId): Result<ProfileDefinition, ProfileResolutionError>;
  plan(scene: SceneV1): Result<ProfilePlan, ProfileResolutionError>;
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

export function createProfileRegistry(): ProfileRegistry {
  const definitions = new Map<ProfileId, ProfileDefinition>();

  function resolve(id: ProfileId): Result<ProfileDefinition, ProfileResolutionError> {
    const definition = definitions.get(id);
    if (!definition) return { ok: false, error: { code: 'profile-unavailable' } };
    return { ok: true, value: definition };
  }

  return {
    register(definition) {
      const { id, revision, programs, sample } = definition;
      if (!PROFILE_IDS.includes(id)) return invalidInput('$.id', 'unknown-profile');
      if (!Number.isSafeInteger(revision) || revision < 1) return invalidInput('$.revision', 'invalid-version');
      if (definitions.has(id)) return { ok: false, error: { code: 'duplicate-profile' } };
      const handles = Object.freeze({ graphics: programs.graphics, audio: programs.audio });
      definitions.set(id, Object.freeze({ id, revision, programs: handles, sample }));
      return { ok: true, value: undefined };
    },
    resolve,
    plan(scene) {
      const result = resolve(scene.context.profile);
      if (!result.ok) return result;
      const { id, revision, programs } = result.value;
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
