import { invalidInput, readOwnFields } from '../../core/src/index.js';
import type { InvalidInput, Result, UnsupportedVersion } from '../../core/src/index.js';
import { validateSemanticParameters } from '../../parameters/src/index.js';
import type { SemanticParameters } from '../../parameters/src/index.js';

export const PROFILE_IDS = Object.freeze([
  'fluid', 'geometric', 'organic', 'atmospheric', 'abstract', 'particle', 'resonance',
] as const);

export type ProfileId = typeof PROFILE_IDS[number];

export interface SemanticContextV1 {
  readonly version: 1;
  readonly profile: ProfileId;
  readonly parameters: SemanticParameters;
}

export interface SceneV1 {
  readonly version: 1;
  readonly context: SemanticContextV1;
  // Формат сцены допускает беззнаковое 32-битное целое.
  readonly seed: number;
}

export type SemanticContextError = InvalidInput | UnsupportedVersion<'$.version'>;

const CONTEXT_FIELDS = ['version', 'profile', 'parameters'] as const;

export function validateSemanticContext(input: unknown): Result<SemanticContextV1, SemanticContextError> {
  // Читаем версию прежде, чем применять схему полей конкретной версии.
  const header = readOwnFields(input, ['version'], '$', { allowExtra: true });
  if (!header.ok) return header;
  const { version } = header.value;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    return invalidInput('$.version', 'invalid-version');
  }
  if (version !== 1) return { ok: false, error: { code: 'unsupported-version', path: '$.version', version } };

  const fields = readOwnFields(input, CONTEXT_FIELDS, '$');
  if (!fields.ok) return fields;
  if (fields.value.version !== 1) return invalidInput('$.version', 'invalid-version');

  const profile = PROFILE_IDS.find((id) => id === fields.value.profile);
  if (!profile) return invalidInput('$.profile', 'unknown-profile');
  const parameters = validateSemanticParameters(fields.value.parameters, '$.parameters');
  if (!parameters.ok) return parameters;
  return { ok: true, value: Object.freeze({ version: 1, profile, parameters: parameters.value }) };
}
