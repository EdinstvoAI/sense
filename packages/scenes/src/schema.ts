import { invalidInput, readOwnFields } from '../../core/src/index.js';
import type { InvalidInput, Result, UnsupportedVersion } from '../../core/src/index.js';
import { PARAMETER_NAMES, validateSemanticParameters } from '../../parameters/src/index.js';
import type { ParameterName, SemanticParameters } from '../../parameters/src/index.js';

export const SCENE_SCHEMA_VERSION = 1 as const;

export const SCENE_LIMITS = Object.freeze({
  maxSerializedBytes: 16_384,
  maxKeyframes: 64,
  maxDurationSeconds: 1_800,
  maxTransitionSeconds: 300,
  maxSeed: 0xFFFFFFFF,
} as const);

export const PROFILE_IDS = Object.freeze([
  'fluid', 'geometric', 'organic', 'atmospheric', 'abstract', 'particle', 'resonance',
] as const);

export type ProfileId = typeof PROFILE_IDS[number];

export const SCENE_EASINGS = Object.freeze([
  'linear', 'smoothstep', 'ease-in-out',
] as const);

export type SceneEasing = typeof SCENE_EASINGS[number];

export interface SemanticContextV1 {
  readonly version: 1;
  readonly profile: ProfileId;
  readonly parameters: SemanticParameters;
}

export interface SceneKeyframeV1 {
  /** Момент начала перехода в секундах от старта сессии (строго возрастающий). */
  readonly atSeconds: number;
  /** Длительность плавного перехода в секундах (0 — мгновенное переключение на atSeconds). */
  readonly transitionSeconds: number;
  /** Декларативная кривая сглаживания без произвольных формул. */
  readonly easing: SceneEasing;
  /** Частичное обновление только семантических параметров (подмножество из 11 параметров). */
  readonly parameters: Readonly<Partial<SemanticParameters>>;
}

export interface SceneV1 {
  readonly version: 1;
  readonly context: SemanticContextV1;
  /** Беззнаковое 32-битное целое для воспроизводимой генерации. */
  readonly seed: number;
  /** Опциональная декларативная временная шкала изменений параметров. */
  readonly timeline?: readonly SceneKeyframeV1[];
}

export type SemanticContextError = InvalidInput | UnsupportedVersion<'$.version'>;
export type SceneError = InvalidInput | UnsupportedVersion<string>;

const CONTEXT_FIELDS = ['version', 'profile', 'parameters'] as const;
const SCENE_REQUIRED_FIELDS = ['version', 'context', 'seed'] as const;
const SCENE_ALLOWED_FIELDS = new Set<PropertyKey>(['version', 'context', 'seed', 'timeline']);
const KEYFRAME_FIELDS = ['atSeconds', 'transitionSeconds', 'easing', 'parameters'] as const;
const PARAMETER_NAME_SET = new Set<string>(PARAMETER_NAMES);
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function validateSemanticContext(
  input: unknown,
  path = '$',
): Result<SemanticContextV1, SemanticContextError> {
  const versionPath = `${path}.version`;
  // Читаем версию прежде, чем применять схему полей конкретной версии.
  const header = readOwnFields(input, ['version'], path, { allowExtra: true });
  if (!header.ok) return header;
  const { version } = header.value;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    return invalidInput(versionPath, 'invalid-version');
  }
  if (version !== 1) {
    return { ok: false, error: { code: 'unsupported-version', path: '$.version', version } };
  }

  const fields = readOwnFields(input, CONTEXT_FIELDS, path);
  if (!fields.ok) return fields;
  if (fields.value.version !== 1) return invalidInput(versionPath, 'invalid-version');

  const profile = PROFILE_IDS.find((id) => id === fields.value.profile);
  if (!profile) return invalidInput(`${path}.profile`, 'unknown-profile');
  const parameters = validateSemanticParameters(fields.value.parameters, `${path}.parameters`);
  if (!parameters.ok) return parameters;
  return { ok: true, value: Object.freeze({ version: 1, profile, parameters: parameters.value }) };
}

function validatePartialSemanticParameters(
  input: unknown,
  path: string,
): Result<Readonly<Partial<SemanticParameters>>, InvalidInput> {
  try {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return invalidInput(path, 'expected-record');
    }
    const proto: unknown = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) {
      return invalidInput(path, 'expected-record');
    }
    const ownKeys = Reflect.ownKeys(input);
    if (ownKeys.length === 0) {
      return invalidInput(path, 'missing-field');
    }

    const result: Partial<Record<ParameterName, number>> = {};
    for (const key of ownKeys) {
      if (typeof key !== 'string' || FORBIDDEN_KEYS.has(key) || !PARAMETER_NAME_SET.has(key)) {
        const suffix = typeof key === 'string' ? `[${JSON.stringify(key)}]` : '';
        return invalidInput(`${path}${suffix}`, 'unexpected-field');
      }
      const desc = Object.getOwnPropertyDescriptor(input, key);
      if (!desc || !desc.enumerable || !Object.hasOwn(desc, 'value')) {
        return invalidInput(`${path}.${key}`, 'invalid-property');
      }
      const val = desc.value;
      if (typeof val !== 'number') return invalidInput(`${path}.${key}`, 'expected-number');
      if (!Number.isFinite(val)) return invalidInput(`${path}.${key}`, 'non-finite');
      if (val < 0 || val > 1) return invalidInput(`${path}.${key}`, 'out-of-range');
      result[key as ParameterName] = normalizeZero(val);
    }
    return { ok: true, value: Object.freeze(result) };
  } catch {
    return invalidInput(path, 'unreadable-record');
  }
}

function validateTimeline(input: unknown, path: string): Result<readonly SceneKeyframeV1[], InvalidInput> {
  try {
    if (!Array.isArray(input)) {
      return invalidInput(path, 'invalid-property');
    }
    if (input.length > SCENE_LIMITS.maxKeyframes) {
      return invalidInput(path, 'out-of-range');
    }
    // Проверяем отсутствие посторонних свойств, дыр и аксессоров на массиве.
    const ownKeys = Reflect.ownKeys(input);
    if (ownKeys.length !== input.length + 1) {
      return invalidInput(path, 'invalid-property');
    }

    const keyframes: SceneKeyframeV1[] = [];
    let prevEndSeconds = 0;
    let prevAtSeconds = 0;

    for (let i = 0; i < input.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(input, i);
      if (!desc || !desc.enumerable || !Object.hasOwn(desc, 'value')) {
        return invalidInput(`${path}[${i}]`, 'invalid-property');
      }
      const itemPath = `${path}[${i}]`;
      const fields = readOwnFields(desc.value, KEYFRAME_FIELDS, itemPath);
      if (!fields.ok) return fields;

      const { atSeconds, transitionSeconds, easing, parameters } = fields.value;
      if (typeof atSeconds !== 'number') return invalidInput(`${itemPath}.atSeconds`, 'expected-number');
      if (!Number.isFinite(atSeconds)) return invalidInput(`${itemPath}.atSeconds`, 'non-finite');
      if (atSeconds <= 0 || atSeconds > SCENE_LIMITS.maxDurationSeconds) {
        return invalidInput(`${itemPath}.atSeconds`, 'out-of-range');
      }
      if (i > 0 && (atSeconds <= prevAtSeconds || atSeconds < prevEndSeconds)) {
        return invalidInput(`${itemPath}.atSeconds`, 'out-of-range');
      }

      if (typeof transitionSeconds !== 'number') return invalidInput(`${itemPath}.transitionSeconds`, 'expected-number');
      if (!Number.isFinite(transitionSeconds)) return invalidInput(`${itemPath}.transitionSeconds`, 'non-finite');
      if (
        transitionSeconds < 0
        || transitionSeconds > SCENE_LIMITS.maxTransitionSeconds
        || atSeconds + transitionSeconds > SCENE_LIMITS.maxDurationSeconds
      ) {
        return invalidInput(`${itemPath}.transitionSeconds`, 'out-of-range');
      }

      const validEasing = SCENE_EASINGS.find((e) => e === easing);
      if (!validEasing) {
        return invalidInput(`${itemPath}.easing`, 'invalid-property');
      }

      const validParams = validatePartialSemanticParameters(parameters, `${itemPath}.parameters`);
      if (!validParams.ok) return validParams;

      prevAtSeconds = atSeconds;
      prevEndSeconds = atSeconds + transitionSeconds;
      keyframes.push(Object.freeze({
        atSeconds: normalizeZero(atSeconds),
        transitionSeconds: normalizeZero(transitionSeconds),
        easing: validEasing,
        parameters: validParams.value,
      }));
    }

    return { ok: true, value: Object.freeze(keyframes) };
  } catch {
    return invalidInput(path, 'unreadable-record');
  }
}

/**
 * Строгая валидация декларативной сцены версии 1.
 * Отделяет художественную конфигурацию от технических настроек и ПДн,
 * отклоняет любые посторонние поля, аксессоры и превышение лимитов сложности.
 */
export function validateScene(input: unknown, path = '$'): Result<SceneV1, SceneError> {
  const versionPath = `${path}.version`;
  const header = readOwnFields(input, ['version'], path, { allowExtra: true });
  if (!header.ok) return header;
  const { version } = header.value;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    return invalidInput(versionPath, 'invalid-version');
  }
  if (version !== SCENE_SCHEMA_VERSION) {
    return { ok: false, error: { code: 'unsupported-version', path: versionPath, version } };
  }

  try {
    const record = input as Record<string, unknown>;
    for (const key of Reflect.ownKeys(record)) {
      if (!SCENE_ALLOWED_FIELDS.has(key)) {
        const suffix = typeof key === 'string' ? `[${JSON.stringify(key)}]` : '';
        return invalidInput(`${path}${suffix}`, 'unexpected-field');
      }
    }

    const required = readOwnFields(record, SCENE_REQUIRED_FIELDS, path, { allowExtra: true });
    if (!required.ok) return required;
    if (required.value.version !== SCENE_SCHEMA_VERSION) {
      return invalidInput(versionPath, 'invalid-version');
    }

    const { seed } = required.value;
    if (typeof seed !== 'number') return invalidInput(`${path}.seed`, 'expected-number');
    if (!Number.isFinite(seed)) return invalidInput(`${path}.seed`, 'non-finite');
    if (!Number.isInteger(seed) || seed < 0 || seed > SCENE_LIMITS.maxSeed) {
      return invalidInput(`${path}.seed`, 'out-of-range');
    }

    const context = validateSemanticContext(required.value.context, `${path}.context`);
    if (!context.ok) return context;

    const timelineDesc = Object.getOwnPropertyDescriptor(record, 'timeline');
    if (timelineDesc === undefined) {
      return {
        ok: true,
        value: Object.freeze({
          version: SCENE_SCHEMA_VERSION,
          context: context.value,
          seed: normalizeZero(seed),
        }),
      };
    }
    if (!timelineDesc.enumerable || !Object.hasOwn(timelineDesc, 'value')) {
      return invalidInput(`${path}.timeline`, 'invalid-property');
    }
    if (timelineDesc.value === undefined) {
      return {
        ok: true,
        value: Object.freeze({
          version: SCENE_SCHEMA_VERSION,
          context: context.value,
          seed: normalizeZero(seed),
        }),
      };
    }

    const timeline = validateTimeline(timelineDesc.value, `${path}.timeline`);
    if (!timeline.ok) return timeline;

    return {
      ok: true,
      value: Object.freeze({
        version: SCENE_SCHEMA_VERSION,
        context: context.value,
        seed: normalizeZero(seed),
        timeline: timeline.value,
      }),
    };
  } catch {
    return invalidInput(path, 'unreadable-record');
  }
}
