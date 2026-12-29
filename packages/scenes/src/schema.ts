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
  minMotifCount: 1,
  maxMotifCount: 5,
  maxThemeNameLength: 48,
  maxLayers: 8,
  maxLayerSymmetry: 12,
} as const);

export const VISUAL_THEME_SCHEMA_VERSION = 1 as const;
export const VISUAL_EFFECTS_SCHEMA_VERSION = 1 as const;
export const LAYER_STACK_SCHEMA_VERSION = 1 as const;

export const VISUAL_LAYER_KINDS = Object.freeze([
  'gradient', 'shape', 'ribbon', 'glow',
] as const);

export type VisualLayerKind = typeof VISUAL_LAYER_KINDS[number];

export const SHAPE_PRIMITIVE_KINDS = Object.freeze([
  'circle', 'ellipse', 'petal', 'stem', 'ring', 'wave',
] as const);

export type ShapePrimitiveKind = typeof SHAPE_PRIMITIVE_KINDS[number];

/**
 * Пакет оптических пост-эффектов, применяемый поверх любой сцены, темы или стека слоёв.
 */
export interface VisualEffectsV1 {
  readonly version: 1;
  /** Аналоговое плёночное зерно + диффузия границ (аэрография), 0..1. */
  readonly grain: number;
  /** Мягкий оптический блум светлых областей, 0..1. */
  readonly bloom: number;
  /** Сглаживание и воздушное растворение краёв, 0..1. */
  readonly soften: number;
  /** Преломление рифлёного/матового стекла, 0..1. */
  readonly glass: number;
  /** Деликатные 4-лучевые звёздные блики, 0..1. */
  readonly starlight: number;
  /** Мягкая оптическая глубина по краям (виньетка), 0..1. */
  readonly vignette: number;
  /** Опциональное органическое вливание цветов между пересекающимися объектами/слоями (0..1, по умолчанию 0). */
  readonly colorBlend: number;
}

export interface VisualEffectsInput {
  readonly version?: 1;
  readonly grain?: number;
  readonly bloom?: number;
  readonly soften?: number;
  readonly glass?: number;
  readonly starlight?: number;
  readonly vignette?: number;
  readonly colorBlend?: number;
}

export const DEFAULT_VISUAL_EFFECTS: VisualEffectsV1 = Object.freeze({
  version: 1,
  grain: 0.38,
  bloom: 0.32,
  soften: 0.35,
  glass: 0,
  starlight: 0,
  vignette: 0.12,
  colorBlend: 0,
});

/** Один декларативный слой в системе слоёв LayerStackV1. */
export interface VisualLayerV1 {
  readonly kind: VisualLayerKind;
  readonly shape?: ShapePrimitiveKind;
  readonly x: number;
  readonly y: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly angle: number;
  readonly opacity: number;
  /** Размытие / edge-dissolve / depth-blur конкретного слоя (0..1). */
  readonly blur: number;
  /** Внутреннее subsurface-свечение слоя (0..1). */
  readonly glow: number;
  /** Радиальная симметрия экземпляров формы (1..12). */
  readonly symmetry: number;
  readonly colorA: RgbColor;
  readonly colorB: RgbColor;
}

export interface VisualLayerInput {
  readonly kind: VisualLayerKind;
  readonly shape?: ShapePrimitiveKind;
  readonly x?: number;
  readonly y?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly angle?: number;
  readonly opacity?: number;
  readonly blur?: number;
  readonly glow?: number;
  readonly symmetry?: number;
  readonly colorA: ColorInput;
  readonly colorB?: ColorInput;
}

/** Декларативный стек из 1..8 слоёв с индивидуальными эффектами (blur, glow, symmetry). */
export interface LayerStackV1 {
  readonly version: 1;
  readonly layers: readonly VisualLayerV1[];
}

/** Нормализованный sRGB-цвет с компонентами в диапазоне [0, 1]. */
export type RgbColor = readonly [number, number, number];

/** Входной цвет для конструктора темы: кортеж [r, g, b] в [0, 1] или hex-строка #RGB / #RRGGBB. */
export type ColorInput = RgbColor | string;

/**
 * Декларативная кастомная визуальная тема версии 1.
 * Перекрашивает все фоны и мотивы WebGL2 и CSS-фоллбэка без произвольного кода GLSL/CSS.
 */
export interface VisualThemeV1 {
  readonly version: 1;
  readonly name?: string;
  readonly surface: RgbColor;
  readonly primary: RgbColor;
  readonly secondary: RgbColor;
  readonly highlight: RgbColor;
  readonly shadow: RgbColor;
  readonly grain: number;
  readonly contrast: number;
}

/** Удобный вход для создания кастомной темы через createVisualTheme(). */
export interface VisualThemeInput {
  readonly version?: 1;
  readonly name?: string;
  readonly surface: ColorInput;
  readonly primary: ColorInput;
  readonly secondary: ColorInput;
  readonly highlight: ColorInput;
  readonly shadow: ColorInput;
  readonly grain?: number;
  readonly contrast?: number;
}

export const DEFAULT_THEME_GRAIN = 0.35;
export const DEFAULT_THEME_CONTRAST = 0.55;

export const PROFILE_IDS = Object.freeze([
  'fluid', 'geometric', 'organic', 'atmospheric', 'abstract', 'particle', 'resonance',
] as const);

export type ProfileId = typeof PROFILE_IDS[number];

export const SCENE_EASINGS = Object.freeze([
  'linear', 'smoothstep', 'ease-in-out',
] as const);

export type SceneEasing = typeof SCENE_EASINGS[number];

export const BACKGROUND_LAYER_IDS = Object.freeze([
  'silk-veil', 'mist-field', 'frosted-glass', 'deep-bloom',
] as const);

export type BackgroundLayerId = typeof BACKGROUND_LAYER_IDS[number];

export const MOTIF_LAYER_IDS = Object.freeze([
  'none', 'botanical-bloom', 'optical-mist', 'infinite-glass', 'pastel-smoke',
] as const);

export type MotifLayerId = typeof MOTIF_LAYER_IDS[number];

export const OPTICS_LAYER_IDS = Object.freeze([
  'paper-grain', 'chromatic-veil', 'frosted-bloom', 'clean-light',
] as const);

export type OpticsLayerId = typeof OPTICS_LAYER_IDS[number];

export const INSTRUMENT_IDS = Object.freeze([
  'felt-piano', 'singing-bowl', 'kalimba-water', 'warm-strings', 'rain-wind',
] as const);

export type InstrumentId = typeof INSTRUMENT_IDS[number];

/**
 * Декларативный 3-слойный визуальный конструктор + выбор процедурного инструмента.
 * Сохраняется в истории сцены (SceneV1) и автоматически связывается со всеми 11 параметрами.
 */
export interface SceneCompositionV1 {
  readonly background: BackgroundLayerId;
  readonly motif: MotifLayerId;
  readonly optics: OpticsLayerId;
  readonly instrument: InstrumentId;
  /** Количество экземпляров мотива на сцене (1..5, по умолчанию 1 — например, букет из нескольких цветков). */
  readonly motifCount?: number;
  /** Опциональная кастомная цветовая тема (VisualThemeV1), применяемая поверх всех слоёв. */
  readonly theme?: VisualThemeV1;
  /** Опциональный пакет оптических эффектов (grain, bloom, soften, glass, starlight, vignette). */
  readonly effects?: VisualEffectsV1;
  /** Опциональный пользовательский стек из 1..8 слоёв (gradient, shape, ribbon, glow). */
  readonly layers?: LayerStackV1;
}

export const DEFAULT_SCENE_COMPOSITION: SceneCompositionV1 = Object.freeze({
  background: 'silk-veil',
  motif: 'none',
  optics: 'paper-grain',
  instrument: 'felt-piano',
  motifCount: 1,
});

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
  /** Опциональная композиция конструктора: фон, образ, оптика и процедурный инструмент. */
  readonly composition?: SceneCompositionV1;
}

export type SemanticContextError = InvalidInput | UnsupportedVersion<'$.version'>;
export type SceneError = InvalidInput | UnsupportedVersion<string>;

const CONTEXT_FIELDS = ['version', 'profile', 'parameters'] as const;
const SCENE_REQUIRED_FIELDS = ['version', 'context', 'seed'] as const;
const SCENE_ALLOWED_FIELDS = new Set<PropertyKey>(['version', 'context', 'seed', 'timeline', 'composition']);
const COMPOSITION_FIELDS = ['background', 'motif', 'optics', 'instrument'] as const;
const COMPOSITION_ALLOWED_FIELDS = new Set<PropertyKey>([
  'background', 'motif', 'optics', 'instrument', 'motifCount', 'theme', 'effects', 'layers',
]);
const EFFECTS_ALLOWED_FIELDS = new Set<PropertyKey>([
  'version', 'grain', 'bloom', 'soften', 'glass', 'starlight', 'vignette', 'colorBlend',
]);
const LAYER_STACK_ALLOWED_FIELDS = new Set<PropertyKey>(['version', 'layers']);
const LAYER_ALLOWED_FIELDS = new Set<PropertyKey>([
  'kind', 'shape', 'x', 'y', 'scaleX', 'scaleY', 'angle', 'opacity', 'blur', 'glow', 'symmetry', 'colorA', 'colorB',
]);
const THEME_COLOR_FIELDS = ['surface', 'primary', 'secondary', 'highlight', 'shadow'] as const;
const THEME_ALLOWED_FIELDS = new Set<PropertyKey>([
  'version', 'name', 'surface', 'primary', 'secondary', 'highlight', 'shadow', 'grain', 'contrast',
]);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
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

function parseColorInput(input: unknown, path: string, allowHex: boolean): Result<RgbColor, InvalidInput> {
  if (allowHex && typeof input === 'string') {
    const trimmed = input.trim();
    if (!HEX_COLOR_RE.test(trimmed)) {
      return invalidInput(path, 'invalid-property');
    }
    const hex = trimmed.slice(1);
    const full = hex.length === 3
      ? `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`
      : hex;
    const r = parseInt(full.slice(0, 2), 16) / 255;
    const g = parseInt(full.slice(2, 4), 16) / 255;
    const b = parseInt(full.slice(4, 6), 16) / 255;
    return { ok: true, value: Object.freeze([r, g, b] as const) };
  }

  if (!Array.isArray(input) || input.length !== 3) {
    return invalidInput(path, 'invalid-property');
  }
  const channels: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(input, i);
    if (!desc || !desc.enumerable || !Object.hasOwn(desc, 'value')) {
      return invalidInput(`${path}[${i}]`, 'invalid-property');
    }
    const ch = desc.value;
    if (typeof ch !== 'number') return invalidInput(`${path}[${i}]`, 'expected-number');
    if (!Number.isFinite(ch)) return invalidInput(`${path}[${i}]`, 'non-finite');
    if (ch < 0 || ch > 1) return invalidInput(`${path}[${i}]`, 'out-of-range');
    channels.push(normalizeZero(ch));
  }
  return { ok: true, value: Object.freeze([channels[0]!, channels[1]!, channels[2]!] as const) };
}

function validateThemeCore(
  input: unknown,
  path: string,
  options: { readonly allowHex: boolean; readonly allowDefaults: boolean },
): Result<VisualThemeV1, InvalidInput> {
  try {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return invalidInput(path, 'expected-record');
    }
    const proto: unknown = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) {
      return invalidInput(path, 'expected-record');
    }
    const record = input as Record<string, unknown>;
    for (const key of Reflect.ownKeys(record)) {
      if (!THEME_ALLOWED_FIELDS.has(key)) {
        const suffix = typeof key === 'string' ? `[${JSON.stringify(key)}]` : '';
        return invalidInput(`${path}${suffix}`, 'unexpected-field');
      }
    }

    const versionDesc = Object.getOwnPropertyDescriptor(record, 'version');
    if (versionDesc !== undefined) {
      if (!versionDesc.enumerable || !Object.hasOwn(versionDesc, 'value')) {
        return invalidInput(`${path}.version`, 'invalid-property');
      }
      if (versionDesc.value !== undefined && versionDesc.value !== VISUAL_THEME_SCHEMA_VERSION) {
        return invalidInput(`${path}.version`, 'invalid-version');
      }
      if (!options.allowDefaults && versionDesc.value !== VISUAL_THEME_SCHEMA_VERSION) {
        return invalidInput(`${path}.version`, 'invalid-version');
      }
    } else if (!options.allowDefaults) {
      return invalidInput(`${path}.version`, 'missing-field');
    }

    let validatedName: string | undefined;
    const nameDesc = Object.getOwnPropertyDescriptor(record, 'name');
    if (nameDesc !== undefined) {
      if (!nameDesc.enumerable || !Object.hasOwn(nameDesc, 'value')) {
        return invalidInput(`${path}.name`, 'invalid-property');
      }
      if (nameDesc.value !== undefined) {
        if (typeof nameDesc.value !== 'string') {
          return invalidInput(`${path}.name`, 'invalid-property');
        }
        const trimmed = nameDesc.value.trim();
        if (
          trimmed.length === 0
          || trimmed.length > SCENE_LIMITS.maxThemeNameLength
          || CONTROL_CHAR_RE.test(trimmed)
        ) {
          return invalidInput(`${path}.name`, 'out-of-range');
        }
        validatedName = trimmed;
      }
    }

    const colors = {} as Record<(typeof THEME_COLOR_FIELDS)[number], RgbColor>;
    for (const field of THEME_COLOR_FIELDS) {
      const desc = Object.getOwnPropertyDescriptor(record, field);
      if (!desc) return invalidInput(`${path}.${field}`, 'missing-field');
      if (!desc.enumerable || !Object.hasOwn(desc, 'value')) {
        return invalidInput(`${path}.${field}`, 'invalid-property');
      }
      const parsed = parseColorInput(desc.value, `${path}.${field}`, options.allowHex);
      if (!parsed.ok) return parsed;
      colors[field] = parsed.value;
    }

    const readUnitScalar = (field: 'grain' | 'contrast', fallback: number): Result<number, InvalidInput> => {
      const desc = Object.getOwnPropertyDescriptor(record, field);
      if (desc === undefined) {
        return options.allowDefaults
          ? { ok: true, value: fallback }
          : invalidInput(`${path}.${field}`, 'missing-field');
      }
      if (!desc.enumerable || !Object.hasOwn(desc, 'value')) {
        return invalidInput(`${path}.${field}`, 'invalid-property');
      }
      if (desc.value === undefined) {
        return options.allowDefaults
          ? { ok: true, value: fallback }
          : invalidInput(`${path}.${field}`, 'missing-field');
      }
      const val = desc.value;
      if (typeof val !== 'number') return invalidInput(`${path}.${field}`, 'expected-number');
      if (!Number.isFinite(val)) return invalidInput(`${path}.${field}`, 'non-finite');
      if (val < 0 || val > 1) return invalidInput(`${path}.${field}`, 'out-of-range');
      return { ok: true, value: normalizeZero(val) };
    };

    const grain = readUnitScalar('grain', DEFAULT_THEME_GRAIN);
    if (!grain.ok) return grain;
    const contrast = readUnitScalar('contrast', DEFAULT_THEME_CONTRAST);
    if (!contrast.ok) return contrast;

    return {
      ok: true,
      value: Object.freeze({
        version: VISUAL_THEME_SCHEMA_VERSION,
        ...(validatedName !== undefined ? { name: validatedName } : {}),
        surface: colors.surface,
        primary: colors.primary,
        secondary: colors.secondary,
        highlight: colors.highlight,
        shadow: colors.shadow,
        grain: grain.value,
        contrast: contrast.value,
      }),
    };
  } catch {
    return invalidInput(path, 'unreadable-record');
  }
}

/**
 * Создаёт и строго валидирует кастомную тему VisualThemeV1.
 * Принимает цвета как в формате hex (#RGB / #RRGGBB), так и в виде нормализованных [r, g, b] в [0, 1].
 */
export function createVisualTheme(
  input: VisualThemeInput,
  path = '$.theme',
): Result<VisualThemeV1, InvalidInput> {
  return validateThemeCore(input, path, { allowHex: true, allowDefaults: true });
}

/**
 * Строгая валидация канонической сериализованной кастомной темы VisualThemeV1.
 */
export function validateVisualTheme(
  input: unknown,
  path = '$.theme',
): Result<VisualThemeV1, InvalidInput> {
  return validateThemeCore(input, path, { allowHex: false, allowDefaults: false });
}

function validateEffectsCore(
  input: unknown,
  path: string,
  allowDefaults: boolean,
): Result<VisualEffectsV1, InvalidInput> {
  try {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return invalidInput(path, 'expected-record');
    }
    const proto: unknown = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) {
      return invalidInput(path, 'expected-record');
    }
    const record = input as Record<string, unknown>;
    for (const key of Reflect.ownKeys(record)) {
      if (!EFFECTS_ALLOWED_FIELDS.has(key)) {
        const suffix = typeof key === 'string' ? `[${JSON.stringify(key)}]` : '';
        return invalidInput(`${path}${suffix}`, 'unexpected-field');
      }
    }
    const vDesc = Object.getOwnPropertyDescriptor(record, 'version');
    if (vDesc !== undefined) {
      if (!vDesc.enumerable || !Object.hasOwn(vDesc, 'value')) {
        return invalidInput(`${path}.version`, 'invalid-property');
      }
      if (vDesc.value !== undefined && vDesc.value !== VISUAL_EFFECTS_SCHEMA_VERSION) {
        return invalidInput(`${path}.version`, 'invalid-version');
      }
      if (!allowDefaults && vDesc.value !== VISUAL_EFFECTS_SCHEMA_VERSION) {
        return invalidInput(`${path}.version`, 'invalid-version');
      }
    } else if (!allowDefaults) {
      return invalidInput(`${path}.version`, 'missing-field');
    }

    const readScalar = (
      field: 'grain' | 'bloom' | 'soften' | 'glass' | 'starlight' | 'vignette' | 'colorBlend',
      fallback: number,
    ): Result<number, InvalidInput> => {
      const desc = Object.getOwnPropertyDescriptor(record, field);
      if (desc === undefined || desc.value === undefined) {
        if (desc !== undefined && (!desc.enumerable || !Object.hasOwn(desc, 'value'))) {
          return invalidInput(`${path}.${field}`, 'invalid-property');
        }
        return allowDefaults ? { ok: true, value: fallback } : invalidInput(`${path}.${field}`, 'missing-field');
      }
      if (!desc.enumerable || !Object.hasOwn(desc, 'value')) {
        return invalidInput(`${path}.${field}`, 'invalid-property');
      }
      const val = desc.value;
      if (typeof val !== 'number') return invalidInput(`${path}.${field}`, 'expected-number');
      if (!Number.isFinite(val)) return invalidInput(`${path}.${field}`, 'non-finite');
      if (val < 0 || val > 1) return invalidInput(`${path}.${field}`, 'out-of-range');
      return { ok: true, value: normalizeZero(val) };
    };

    const grain = readScalar('grain', DEFAULT_VISUAL_EFFECTS.grain);
    if (!grain.ok) return grain;
    const bloom = readScalar('bloom', DEFAULT_VISUAL_EFFECTS.bloom);
    if (!bloom.ok) return bloom;
    const soften = readScalar('soften', DEFAULT_VISUAL_EFFECTS.soften);
    if (!soften.ok) return soften;
    const glass = readScalar('glass', DEFAULT_VISUAL_EFFECTS.glass);
    if (!glass.ok) return glass;
    const starlight = readScalar('starlight', DEFAULT_VISUAL_EFFECTS.starlight);
    if (!starlight.ok) return starlight;
    const vignette = readScalar('vignette', DEFAULT_VISUAL_EFFECTS.vignette);
    if (!vignette.ok) return vignette;
    const colorBlend = readScalar('colorBlend', DEFAULT_VISUAL_EFFECTS.colorBlend);
    if (!colorBlend.ok) return colorBlend;

    return {
      ok: true,
      value: Object.freeze({
        version: VISUAL_EFFECTS_SCHEMA_VERSION,
        grain: grain.value,
        bloom: bloom.value,
        soften: soften.value,
        glass: glass.value,
        starlight: starlight.value,
        vignette: vignette.value,
        colorBlend: colorBlend.value,
      }),
    };
  } catch {
    return invalidInput(path, 'unreadable-record');
  }
}

export function createVisualEffects(
  input: VisualEffectsInput = {},
  path = '$.effects',
): Result<VisualEffectsV1, InvalidInput> {
  return validateEffectsCore(input, path, true);
}

export function validateVisualEffects(
  input: unknown,
  path = '$.effects',
): Result<VisualEffectsV1, InvalidInput> {
  return validateEffectsCore(input, path, false);
}

function validateLayerItem(
  input: unknown,
  path: string,
  options: { readonly allowHex: boolean; readonly allowDefaults: boolean },
): Result<VisualLayerV1, InvalidInput> {
  try {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return invalidInput(path, 'expected-record');
    }
    const proto: unknown = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) {
      return invalidInput(path, 'expected-record');
    }
    const record = input as Record<string, unknown>;
    for (const key of Reflect.ownKeys(record)) {
      if (!LAYER_ALLOWED_FIELDS.has(key)) {
        const suffix = typeof key === 'string' ? `[${JSON.stringify(key)}]` : '';
        return invalidInput(`${path}${suffix}`, 'unexpected-field');
      }
    }

    const kindDesc = Object.getOwnPropertyDescriptor(record, 'kind');
    if (!kindDesc || !kindDesc.enumerable || !Object.hasOwn(kindDesc, 'value')) {
      return invalidInput(`${path}.kind`, 'missing-field');
    }
    const kind = VISUAL_LAYER_KINDS.find((k) => k === kindDesc.value);
    if (!kind) return invalidInput(`${path}.kind`, 'invalid-property');

    let shape: ShapePrimitiveKind | undefined;
    const shapeDesc = Object.getOwnPropertyDescriptor(record, 'shape');
    if (shapeDesc !== undefined && shapeDesc.value !== undefined) {
      if (!shapeDesc.enumerable || !Object.hasOwn(shapeDesc, 'value')) {
        return invalidInput(`${path}.shape`, 'invalid-property');
      }
      const found = SHAPE_PRIMITIVE_KINDS.find((s) => s === shapeDesc.value);
      if (!found) return invalidInput(`${path}.shape`, 'invalid-property');
      shape = found;
    } else if (kind === 'shape') {
      shape = options.allowDefaults ? 'circle' : undefined;
      if (!shape) return invalidInput(`${path}.shape`, 'missing-field');
    }

    const readNum = (
      field: string,
      min: number,
      max: number,
      fallback: number,
      isInt = false,
    ): Result<number, InvalidInput> => {
      const desc = Object.getOwnPropertyDescriptor(record, field);
      if (desc === undefined || desc.value === undefined) {
        if (desc !== undefined && (!desc.enumerable || !Object.hasOwn(desc, 'value'))) {
          return invalidInput(`${path}.${field}`, 'invalid-property');
        }
        return options.allowDefaults
          ? { ok: true, value: fallback }
          : invalidInput(`${path}.${field}`, 'missing-field');
      }
      if (!desc.enumerable || !Object.hasOwn(desc, 'value')) {
        return invalidInput(`${path}.${field}`, 'invalid-property');
      }
      const v = desc.value;
      if (typeof v !== 'number') return invalidInput(`${path}.${field}`, 'expected-number');
      if (!Number.isFinite(v)) return invalidInput(`${path}.${field}`, 'non-finite');
      if (v < min || v > max || (isInt && !Number.isInteger(v))) {
        return invalidInput(`${path}.${field}`, 'out-of-range');
      }
      return { ok: true, value: normalizeZero(v) };
    };

    const x = readNum('x', -1.5, 1.5, 0); if (!x.ok) return x;
    const y = readNum('y', -1.5, 1.5, 0); if (!y.ok) return y;
    const scaleX = readNum('scaleX', 0.05, 3.0, 0.45); if (!scaleX.ok) return scaleX;
    const scaleY = readNum('scaleY', 0.05, 3.0, 0.45); if (!scaleY.ok) return scaleY;
    const angle = readNum('angle', -6.3, 6.3, 0); if (!angle.ok) return angle;
    const opacity = readNum('opacity', 0, 1, 1); if (!opacity.ok) return opacity;
    const blur = readNum('blur', 0, 1, 0.35); if (!blur.ok) return blur;
    const glow = readNum('glow', 0, 1, 0.30); if (!glow.ok) return glow;
    const symmetry = readNum('symmetry', 1, SCENE_LIMITS.maxLayerSymmetry, 1, true); if (!symmetry.ok) return symmetry;

    const colADesc = Object.getOwnPropertyDescriptor(record, 'colorA');
    if (!colADesc || !colADesc.enumerable || !Object.hasOwn(colADesc, 'value')) {
      return invalidInput(`${path}.colorA`, 'missing-field');
    }
    const colorA = parseColorInput(colADesc.value, `${path}.colorA`, options.allowHex);
    if (!colorA.ok) return colorA;

    const colBDesc = Object.getOwnPropertyDescriptor(record, 'colorB');
    let colorB: RgbColor;
    if (colBDesc === undefined || colBDesc.value === undefined) {
      if (colBDesc !== undefined && (!colBDesc.enumerable || !Object.hasOwn(colBDesc, 'value'))) {
        return invalidInput(`${path}.colorB`, 'invalid-property');
      }
      if (!options.allowDefaults) return invalidInput(`${path}.colorB`, 'missing-field');
      colorB = colorA.value;
    } else {
      if (!colBDesc.enumerable || !Object.hasOwn(colBDesc, 'value')) {
        return invalidInput(`${path}.colorB`, 'invalid-property');
      }
      const parsedB = parseColorInput(colBDesc.value, `${path}.colorB`, options.allowHex);
      if (!parsedB.ok) return parsedB;
      colorB = parsedB.value;
    }

    return {
      ok: true,
      value: Object.freeze({
        kind,
        ...(shape !== undefined ? { shape } : {}),
        x: x.value,
        y: y.value,
        scaleX: scaleX.value,
        scaleY: scaleY.value,
        angle: angle.value,
        opacity: opacity.value,
        blur: blur.value,
        glow: glow.value,
        symmetry: symmetry.value,
        colorA: colorA.value,
        colorB,
      }),
    };
  } catch {
    return invalidInput(path, 'unreadable-record');
  }
}

export function createLayerStack(
  layers: readonly VisualLayerInput[],
  path = '$.layers',
): Result<LayerStackV1, InvalidInput> {
  if (!Array.isArray(layers) || layers.length === 0 || layers.length > SCENE_LIMITS.maxLayers) {
    return invalidInput(path, 'out-of-range');
  }
  const out: VisualLayerV1[] = [];
  for (let i = 0; i < layers.length; i += 1) {
    const item = validateLayerItem(layers[i], `${path}[${i}]`, { allowHex: true, allowDefaults: true });
    if (!item.ok) return item;
    out.push(item.value);
  }
  return {
    ok: true,
    value: Object.freeze({
      version: LAYER_STACK_SCHEMA_VERSION,
      layers: Object.freeze(out),
    }),
  };
}

export function validateLayerStack(
  input: unknown,
  path = '$.layers',
): Result<LayerStackV1, InvalidInput> {
  try {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return invalidInput(path, 'expected-record');
    }
    const proto: unknown = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) {
      return invalidInput(path, 'expected-record');
    }
    const record = input as Record<string, unknown>;
    for (const key of Reflect.ownKeys(record)) {
      if (!LAYER_STACK_ALLOWED_FIELDS.has(key)) {
        const suffix = typeof key === 'string' ? `[${JSON.stringify(key)}]` : '';
        return invalidInput(`${path}${suffix}`, 'unexpected-field');
      }
    }
    const vDesc = Object.getOwnPropertyDescriptor(record, 'version');
    if (!vDesc || !vDesc.enumerable || !Object.hasOwn(vDesc, 'value') || vDesc.value !== LAYER_STACK_SCHEMA_VERSION) {
      return invalidInput(`${path}.version`, 'invalid-version');
    }
    const lDesc = Object.getOwnPropertyDescriptor(record, 'layers');
    if (!lDesc || !lDesc.enumerable || !Object.hasOwn(lDesc, 'value') || !Array.isArray(lDesc.value)) {
      return invalidInput(`${path}.layers`, 'invalid-property');
    }
    if (lDesc.value.length === 0 || lDesc.value.length > SCENE_LIMITS.maxLayers) {
      return invalidInput(`${path}.layers`, 'out-of-range');
    }
    const out: VisualLayerV1[] = [];
    for (let i = 0; i < lDesc.value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(lDesc.value, i);
      if (!desc || !desc.enumerable || !Object.hasOwn(desc, 'value')) {
        return invalidInput(`${path}.layers[${i}]`, 'invalid-property');
      }
      const item = validateLayerItem(desc.value, `${path}.layers[${i}]`, { allowHex: false, allowDefaults: false });
      if (!item.ok) return item;
      out.push(item.value);
    }
    return {
      ok: true,
      value: Object.freeze({
        version: LAYER_STACK_SCHEMA_VERSION,
        layers: Object.freeze(out),
      }),
    };
  } catch {
    return invalidInput(path, 'unreadable-record');
  }
}

export function validateSceneComposition(
  input: unknown,
  path = '$.composition',
): Result<SceneCompositionV1, InvalidInput> {
  const fields = readOwnFields(input, COMPOSITION_FIELDS, path, { allowExtra: true });
  if (!fields.ok) return fields;

  try {
    const record = input as Record<string, unknown>;
    for (const key of Reflect.ownKeys(record)) {
      if (!COMPOSITION_ALLOWED_FIELDS.has(key)) {
        const suffix = typeof key === 'string' ? `[${JSON.stringify(key)}]` : '';
        return invalidInput(`${path}${suffix}`, 'unexpected-field');
      }
    }

    const background = BACKGROUND_LAYER_IDS.find((id) => id === fields.value.background);
    if (!background) return invalidInput(`${path}.background`, 'invalid-property');

    const motif = MOTIF_LAYER_IDS.find((id) => id === fields.value.motif);
    if (!motif) return invalidInput(`${path}.motif`, 'invalid-property');

    const optics = OPTICS_LAYER_IDS.find((id) => id === fields.value.optics);
    if (!optics) return invalidInput(`${path}.optics`, 'invalid-property');

    const instrument = INSTRUMENT_IDS.find((id) => id === fields.value.instrument);
    if (!instrument) return invalidInput(`${path}.instrument`, 'invalid-property');

    let validatedCount: number | undefined;
    const countDesc = Object.getOwnPropertyDescriptor(record, 'motifCount');
    if (countDesc !== undefined) {
      if (!countDesc.enumerable || !Object.hasOwn(countDesc, 'value')) {
        return invalidInput(`${path}.motifCount`, 'invalid-property');
      }
      if (countDesc.value !== undefined) {
        const c = countDesc.value;
        if (typeof c !== 'number') return invalidInput(`${path}.motifCount`, 'expected-number');
        if (!Number.isFinite(c)) return invalidInput(`${path}.motifCount`, 'non-finite');
        if (!Number.isInteger(c) || c < SCENE_LIMITS.minMotifCount || c > SCENE_LIMITS.maxMotifCount) {
          return invalidInput(`${path}.motifCount`, 'out-of-range');
        }
        validatedCount = c;
      }
    }

    let validatedTheme: VisualThemeV1 | undefined;
    const themeDesc = Object.getOwnPropertyDescriptor(record, 'theme');
    if (themeDesc !== undefined) {
      if (!themeDesc.enumerable || !Object.hasOwn(themeDesc, 'value')) {
        return invalidInput(`${path}.theme`, 'invalid-property');
      }
      if (themeDesc.value !== undefined) {
        const parsedTheme = validateVisualTheme(themeDesc.value, `${path}.theme`);
        if (!parsedTheme.ok) return parsedTheme;
        validatedTheme = parsedTheme.value;
      }
    }

    let validatedEffects: VisualEffectsV1 | undefined;
    const effDesc = Object.getOwnPropertyDescriptor(record, 'effects');
    if (effDesc !== undefined) {
      if (!effDesc.enumerable || !Object.hasOwn(effDesc, 'value')) {
        return invalidInput(`${path}.effects`, 'invalid-property');
      }
      if (effDesc.value !== undefined) {
        const parsedEff = validateVisualEffects(effDesc.value, `${path}.effects`);
        if (!parsedEff.ok) return parsedEff;
        validatedEffects = parsedEff.value;
      }
    }

    let validatedLayers: LayerStackV1 | undefined;
    const layersDesc = Object.getOwnPropertyDescriptor(record, 'layers');
    if (layersDesc !== undefined) {
      if (!layersDesc.enumerable || !Object.hasOwn(layersDesc, 'value')) {
        return invalidInput(`${path}.layers`, 'invalid-property');
      }
      if (layersDesc.value !== undefined) {
        const parsedLayers = validateLayerStack(layersDesc.value, `${path}.layers`);
        if (!parsedLayers.ok) return parsedLayers;
        validatedLayers = parsedLayers.value;
      }
    }

    return {
      ok: true,
      value: Object.freeze({
        background,
        motif,
        optics,
        instrument,
        ...(validatedCount !== undefined ? { motifCount: validatedCount } : {}),
        ...(validatedTheme !== undefined ? { theme: validatedTheme } : {}),
        ...(validatedEffects !== undefined ? { effects: validatedEffects } : {}),
        ...(validatedLayers !== undefined ? { layers: validatedLayers } : {}),
      }),
    };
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

    let validatedTimeline: readonly SceneKeyframeV1[] | undefined;
    const timelineDesc = Object.getOwnPropertyDescriptor(record, 'timeline');
    if (timelineDesc !== undefined) {
      if (!timelineDesc.enumerable || !Object.hasOwn(timelineDesc, 'value')) {
        return invalidInput(`${path}.timeline`, 'invalid-property');
      }
      if (timelineDesc.value !== undefined) {
        const timeline = validateTimeline(timelineDesc.value, `${path}.timeline`);
        if (!timeline.ok) return timeline;
        validatedTimeline = timeline.value;
      }
    }

    let validatedComposition: SceneCompositionV1 | undefined;
    const compositionDesc = Object.getOwnPropertyDescriptor(record, 'composition');
    if (compositionDesc !== undefined) {
      if (!compositionDesc.enumerable || !Object.hasOwn(compositionDesc, 'value')) {
        return invalidInput(`${path}.composition`, 'invalid-property');
      }
      if (compositionDesc.value !== undefined) {
        const composition = validateSceneComposition(compositionDesc.value, `${path}.composition`);
        if (!composition.ok) return composition;
        validatedComposition = composition.value;
      }
    }

    const result: SceneV1 = {
      version: SCENE_SCHEMA_VERSION,
      context: context.value,
      seed: normalizeZero(seed),
      ...(validatedTimeline !== undefined ? { timeline: validatedTimeline } : {}),
      ...(validatedComposition !== undefined ? { composition: validatedComposition } : {}),
    };
    return { ok: true, value: Object.freeze(result) };
  } catch {
    return invalidInput(path, 'unreadable-record');
  }
}
