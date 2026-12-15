import { invalidInput } from '../../core/src/index.js';
import type { InvalidInput, Result } from '../../core/src/index.js';

export const SDK_LIMITS = Object.freeze({
  maxInstances: 4,
  maxRecordKeys: 32,
  maxArrayLength: 64,
  maxInputDepth: 6,
  maxTotalNodes: 256,
  maxStringLength: 128,
  minPrepareIntervalMs: 50,
} as const);

export interface NormalizationLimits {
  readonly maxRecordKeys?: number;
  readonly maxArrayLength?: number;
  readonly maxInputDepth?: number;
  readonly maxTotalNodes?: number;
  readonly maxStringLength?: number;
  readonly allowCrossRealm?: boolean;
}

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function hasOwnFunction(target: object, key: string): boolean {
  const desc = Object.getOwnPropertyDescriptor(target, key);
  return desc !== undefined && Object.hasOwn(desc, 'value') && typeof desc.value === 'function';
}

/**
 * Проверяет, является ли значение обычным объектом (plain record):
 * - либо без прототипа (Object.create(null)),
 * - либо с Object.prototype текущего realm,
 * - либо (при allowCrossRealm) с Object.prototype другого JS realm (iframe / vm),
 *   у которого прототип верхнего уровня — null, присутствуют стандартные
 *   функции Object.prototype (constructor, hasOwnProperty, toString),
 *   отсутствуют пользовательские Symbol.toStringTag-аксессоры, а toString-тег — '[object Object]'.
 */
export function isPlainRecord(value: unknown, allowCrossRealm = true): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto === null || proto === Object.prototype) return true;
  if (!allowCrossRealm) return false;
  if (typeof proto !== 'object' || Object.getPrototypeOf(proto) !== null) return false;
  // Отсекаем пользовательские прототипы вида Object.create(null) без методов Object.prototype.
  if (
    !hasOwnFunction(proto, 'constructor')
    || !hasOwnFunction(proto, 'hasOwnProperty')
    || !hasOwnFunction(proto, 'toString')
  ) {
    return false;
  }
  // Защита от запуска пользовательского getter на Symbol.toStringTag до проверки дескрипторов.
  if (
    Object.getOwnPropertyDescriptor(value, Symbol.toStringTag) !== undefined
    || Object.getOwnPropertyDescriptor(proto, Symbol.toStringTag) !== undefined
  ) {
    return false;
  }
  return Object.prototype.toString.call(value) === '[object Object]';
}

function pickPositiveIntLimit(value: number | undefined, fallback: number, hardMax: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return fallback;
  }
  return Math.min(value, hardMax);
}

/**
 * Безопасно нормализует недоверенный объект (в том числе из другого JS realm)
 * в новый рекурсивно замороженный объект текущего realm до первого await:
 * - ограничивает глубину и число ключей без материализации огромных списков через Reflect.ownKeys,
 * - отклоняет аксессоры (getter/setter), символьные ключи, циклические ссылки и функции.
 */
export function normalizeUntrustedRecord(
  input: unknown,
  path = '$',
  limits: NormalizationLimits = {},
): Result<Record<string, unknown>, InvalidInput> {
  const maxKeys = pickPositiveIntLimit(limits.maxRecordKeys, SDK_LIMITS.maxRecordKeys, SDK_LIMITS.maxRecordKeys);
  const maxArrayLen = pickPositiveIntLimit(limits.maxArrayLength, SDK_LIMITS.maxArrayLength, SDK_LIMITS.maxArrayLength);
  const maxDepth = pickPositiveIntLimit(limits.maxInputDepth, SDK_LIMITS.maxInputDepth, SDK_LIMITS.maxInputDepth);
  const maxTotalNodes = pickPositiveIntLimit(limits.maxTotalNodes, SDK_LIMITS.maxTotalNodes, SDK_LIMITS.maxTotalNodes);
  const maxStringLen = pickPositiveIntLimit(limits.maxStringLength, SDK_LIMITS.maxStringLength, SDK_LIMITS.maxStringLength);
  const allowCrossRealm = limits.allowCrossRealm ?? true;
  const seen = new WeakSet<object>();
  let visitedNodes = 0;

  function cloneValue(value: unknown, currentPath: string, depth: number): Result<unknown, InvalidInput> {
    visitedNodes += 1;
    if (visitedNodes > maxTotalNodes) {
      return invalidInput(currentPath, 'out-of-range');
    }
    if (value === null || typeof value === 'boolean') {
      return { ok: true, value };
    }
    if (typeof value === 'number') {
      return { ok: true, value };
    }
    if (typeof value === 'string') {
      if (value.length > maxStringLen) {
        return invalidInput(currentPath, 'out-of-range');
      }
      return { ok: true, value };
    }
    if (typeof value !== 'object') {
      return invalidInput(currentPath, 'invalid-property');
    }
    if (depth >= maxDepth) {
      return invalidInput(currentPath, 'out-of-range');
    }
    if (seen.has(value)) {
      return invalidInput(currentPath, 'unreadable-record');
    }

    seen.add(value);
    try {
      // Поддержка вложенных плотных массивов (например, timeline в SceneV1) на глубине > 0.
      if (depth > 0 && Array.isArray(value)) {
        if (value.length > maxArrayLen) {
          return invalidInput(currentPath, 'out-of-range');
        }
        const symbols = Object.getOwnPropertySymbols(value);
        if (symbols.length > 0) {
          return invalidInput(currentPath, 'unexpected-field');
        }
        const ownNames = Object.getOwnPropertyNames(value);
        if (ownNames.length !== value.length + 1) {
          return invalidInput(currentPath, 'invalid-property');
        }
        const copy: unknown[] = [];
        for (let i = 0; i < value.length; i += 1) {
          const desc = Object.getOwnPropertyDescriptor(value, i);
          if (!desc || !desc.enumerable || !Object.hasOwn(desc, 'value')) {
            return invalidInput(`${currentPath}[${i}]`, 'invalid-property');
          }
          const item = cloneValue(desc.value, `${currentPath}[${i}]`, depth + 1);
          if (!item.ok) return item;
          copy.push(item.value);
        }
        return { ok: true, value: Object.freeze(copy) };
      }

      if (!isPlainRecord(value, allowCrossRealm)) {
        return invalidInput(currentPath, 'expected-record');
      }
      // Проверяем отсутствие символьных ключей (быстрый путь на малых объектах).
      const symbols = Object.getOwnPropertySymbols(value);
      if (symbols.length > 0) {
        return invalidInput(currentPath, 'unexpected-field');
      }

      const target: Record<string, unknown> = {};
      let keyCount = 0;
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        if (FORBIDDEN_KEYS.has(key)) {
          return invalidInput(`${currentPath}.${key}`, 'unexpected-field');
        }
        keyCount += 1;
        if (keyCount > maxKeys) {
          return invalidInput(currentPath, 'out-of-range');
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
          return invalidInput(`${currentPath}.${key}`, 'invalid-property');
        }
        const child = cloneValue(descriptor.value, `${currentPath}.${key}`, depth + 1);
        if (!child.ok) return child;
        Object.defineProperty(target, key, {
          value: child.value,
          enumerable: true,
          writable: false,
          configurable: false,
        });
      }

      // Проверяем, нет ли скрытых неперечисляемых собственных строковых полей (например, скрытый аксессор).
      const ownNames = Object.getOwnPropertyNames(value);
      if (ownNames.length > maxKeys) {
        return invalidInput(currentPath, 'out-of-range');
      }
      if (ownNames.length !== keyCount) {
        for (let i = 0; i < ownNames.length; i += 1) {
          const name = ownNames[i];
          const desc = Object.getOwnPropertyDescriptor(value, name);
          if (!desc || !desc.enumerable || !Object.hasOwn(desc, 'value')) {
            return invalidInput(`${currentPath}.${name}`, 'invalid-property');
          }
        }
      }

      return { ok: true, value: Object.freeze(target) };
    } catch {
      return invalidInput(currentPath, 'unreadable-record');
    } finally {
      seen.delete(value);
    }
  }

  const normalized = cloneValue(input, path, 0);
  if (!normalized.ok) return normalized;
  if (!isPlainRecord(normalized.value, false)) {
    return invalidInput(path, 'expected-record');
  }
  return { ok: true, value: normalized.value };
}
