import { invalidInput } from '../../core/src/index.js';
import type { Result } from '../../core/src/index.js';
import { PARAMETER_NAMES } from '../../parameters/src/index.js';
import type { ParameterName } from '../../parameters/src/index.js';
import { migrateScene } from './migrations.js';
import { SCENE_LIMITS, validateScene } from './schema.js';
import type { SceneError, SceneV1 } from './schema.js';

const FORBIDDEN_JSON_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

/**
 * Вычисляет размер строки в байтах UTF-8 без зависимостей от Node/DOM.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7F) {
      bytes += 1;
    } else if (code <= 0x7FF) {
      bytes += 2;
    } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function canonicalizeScene(scene: SceneV1): Record<string, unknown> {
  const orderedParams: Record<string, number> = {};
  for (const name of PARAMETER_NAMES) {
    orderedParams[name] = scene.context.parameters[name];
  }

  const base: Record<string, unknown> = {
    version: scene.version,
    seed: scene.seed,
    context: {
      version: scene.context.version,
      profile: scene.context.profile,
      parameters: orderedParams,
    },
  };

  if (scene.timeline && scene.timeline.length > 0) {
    base.timeline = scene.timeline.map((kf) => {
      const orderedKfParams: Record<string, number> = {};
      for (const name of PARAMETER_NAMES) {
        const val = kf.parameters[name as ParameterName];
        if (val !== undefined) {
          orderedKfParams[name] = val;
        }
      }
      return {
        atSeconds: kf.atSeconds,
        transitionSeconds: kf.transitionSeconds,
        easing: kf.easing,
        parameters: orderedKfParams,
      };
    });
  }

  if (scene.composition) {
    const th = scene.composition.theme;
    const ef = scene.composition.effects;
    const ls = scene.composition.layers;
    base.composition = {
      background: scene.composition.background,
      motif: scene.composition.motif,
      optics: scene.composition.optics,
      instrument: scene.composition.instrument,
      ...(scene.composition.motifCount !== undefined ? { motifCount: scene.composition.motifCount } : {}),
      ...(th !== undefined ? {
        theme: {
          version: th.version,
          ...(th.name !== undefined ? { name: th.name } : {}),
          surface: [th.surface[0], th.surface[1], th.surface[2]],
          primary: [th.primary[0], th.primary[1], th.primary[2]],
          secondary: [th.secondary[0], th.secondary[1], th.secondary[2]],
          highlight: [th.highlight[0], th.highlight[1], th.highlight[2]],
          shadow: [th.shadow[0], th.shadow[1], th.shadow[2]],
          grain: th.grain,
          contrast: th.contrast,
        },
      } : {}),
      ...(ef !== undefined ? {
        effects: {
          version: ef.version,
          grain: ef.grain,
          bloom: ef.bloom,
          soften: ef.soften,
          glass: ef.glass,
          starlight: ef.starlight,
          vignette: ef.vignette,
          colorBlend: ef.colorBlend,
        },
      } : {}),
      ...(ls !== undefined ? {
        layers: {
          version: ls.version,
          layers: ls.layers.map((l) => ({
            kind: l.kind,
            ...(l.shape !== undefined ? { shape: l.shape } : {}),
            x: l.x,
            y: l.y,
            scaleX: l.scaleX,
            scaleY: l.scaleY,
            angle: l.angle,
            opacity: l.opacity,
            blur: l.blur,
            glow: l.glow,
            symmetry: l.symmetry,
            colorA: [l.colorA[0], l.colorA[1], l.colorA[2]],
            colorB: [l.colorB[0], l.colorB[1], l.colorB[2]],
          })),
        },
      } : {}),
    };
  }

  return base;
}

/**
 * Явный экспорт декларативной конфигурации сцены и seed в канонический JSON.
 * Не экспортирует временное состояние сессии, технические настройки или ПДн.
 */
export function exportScene(input: unknown): Result<string, SceneError> {
  const validated = validateScene(input, '$');
  if (!validated.ok) return validated;

  const json = JSON.stringify(canonicalizeScene(validated.value));
  if (utf8ByteLength(json) > SCENE_LIMITS.maxSerializedBytes) {
    return invalidInput('$', 'out-of-range');
  }
  return { ok: true, value: json };
}

/**
 * Безопасный импорт и восстановление декларативной сцены из JSON-строки:
 * - проверяет лимит размера в байтах UTF-8 до JSON.parse,
 * - отклоняет повреждённый JSON и ключи prototype pollution (__proto__, constructor, prototype),
 * - применяет миграции (v0 -> v1) и строгую валидацию схемы,
 * - возвращает рекурсивно замороженный SceneV1.
 */
export function importScene(serialized: unknown): Result<SceneV1, SceneError> {
  if (typeof serialized !== 'string') {
    return invalidInput('$', 'invalid-property');
  }
  if (serialized.length === 0 || utf8ByteLength(serialized) > SCENE_LIMITS.maxSerializedBytes) {
    return invalidInput('$', 'out-of-range');
  }

  let parsed: unknown;
  let forbiddenKey: string | null = null;
  try {
    parsed = JSON.parse(serialized, (key, value: unknown) => {
      if (key !== '' && FORBIDDEN_JSON_KEYS.has(key)) {
        forbiddenKey = key;
      }
      return value;
    });
  } catch {
    return invalidInput('$', 'unreadable-record');
  }

  if (forbiddenKey !== null) {
    return invalidInput(`$[${JSON.stringify(forbiddenKey)}]`, 'unexpected-field');
  }

  return migrateScene(parsed, '$');
}
