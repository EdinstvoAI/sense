export type Position3 = readonly [number, number, number];

// Редкие общие ориентиры. Массовое состояние частиц и буферы остаются у адаптеров.
export type SpatialFeature =
  | { readonly kind: 'particle-emitter'; readonly position: Position3; readonly flow: Position3; readonly intensity: number }
  | { readonly kind: 'resonant-mode'; readonly axis: Position3; readonly phaseTurns: number; readonly amplitude: number }
  | { readonly kind: 'branch'; readonly from: Position3; readonly to: Position3; readonly growth: number };

// Координаты центра [-1, 1], остальные безразмерные значения [0, 1].
export interface SpatialFrame {
  readonly centerX: number;
  readonly centerY: number;
  readonly spread: number;
  readonly depth: number;
  readonly activity: number;
  readonly pulse: number;
  readonly features?: readonly SpatialFeature[];
}

function between(value: unknown, min = 0, max = 1): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function plainFields(value: object, fields: readonly string[], optional?: string): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length && !(optional && keys.length === fields.length + 1)) return false;
  for (const key of keys) {
    if (typeof key !== 'string' || (key !== optional && !fields.includes(key))) return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return false;
  }
  return fields.every((key) => Object.hasOwn(value, key));
}

function dataArray(value: unknown[], length: number): boolean {
  if (Object.getPrototypeOf(value) !== Array.prototype || value.length !== length
    || Reflect.ownKeys(value).length !== length + 1) return false;
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return false;
  }
  return true;
}

const frameFields = ['centerX', 'centerY', 'spread', 'depth', 'activity', 'pulse'];
const emitterFields = ['kind', 'position', 'flow', 'intensity'];
const modeFields = ['kind', 'axis', 'phaseTurns', 'amplitude'];
const branchFields = ['kind', 'from', 'to', 'growth'];

function vector(value: unknown): value is Position3 {
  return Array.isArray(value) && dataArray(value, 3)
    && between(value[0], -1, 1) && between(value[1], -1, 1) && between(value[2], -1, 1);
}

function validFeature(feature: SpatialFeature): boolean {
  if (!feature || typeof feature !== 'object') return false;
  const kind = Object.getOwnPropertyDescriptor(feature, 'kind');
  switch (kind?.value) {
    case 'particle-emitter': return feature.kind === 'particle-emitter' && plainFields(feature, emitterFields)
      && vector(feature.position) && vector(feature.flow) && between(feature.intensity);
    case 'resonant-mode': return feature.kind === 'resonant-mode' && plainFields(feature, modeFields)
      && vector(feature.axis) && between(feature.phaseTurns) && between(feature.amplitude);
    case 'branch': return feature.kind === 'branch' && plainFields(feature, branchFields)
      && vector(feature.from) && vector(feature.to) && between(feature.growth);
    default: return false;
  }
}

export function validSpatialFrame(frame: SpatialFrame): boolean {
  if (!frame || typeof frame !== 'object' || !plainFields(frame, frameFields, 'features')) return false;
  const { centerX, centerY, spread, depth, activity, pulse, features } = frame;
  if (!between(centerX, -1, 1) || !between(centerY, -1, 1)
    || !between(spread) || !between(depth) || !between(activity) || !between(pulse)) return false;
  if (features === undefined) return true;
  if (!Array.isArray(features) || features.length > 64 || !dataArray(features, features.length)) return false;
  for (const feature of features) {
    if (!validFeature(feature)) return false;
  }
  return true;
}

// Профиль передаёт владение записью. После проверки она замораживается без копирования.
export function freezeSpatialFrame(frame: SpatialFrame): SpatialFrame {
  if (frame.features) {
    for (const feature of frame.features) {
      switch (feature.kind) {
        case 'particle-emitter': Object.freeze(feature.position); Object.freeze(feature.flow); break;
        case 'resonant-mode': Object.freeze(feature.axis); break;
        case 'branch': Object.freeze(feature.from); Object.freeze(feature.to); break;
      }
      Object.freeze(feature);
    }
    Object.freeze(frame.features);
  }
  return Object.freeze(frame);
}
