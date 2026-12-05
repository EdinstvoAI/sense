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

function vector(value: unknown): value is Position3 {
  return Array.isArray(value) && value.length === 3
    && between(value[0], -1, 1) && between(value[1], -1, 1) && between(value[2], -1, 1);
}

function validFeature(feature: SpatialFeature): boolean {
  if (!feature || typeof feature !== 'object') return false;
  switch (feature.kind) {
    case 'particle-emitter': return vector(feature.position) && vector(feature.flow) && between(feature.intensity);
    case 'resonant-mode': return vector(feature.axis) && between(feature.phaseTurns) && between(feature.amplitude);
    case 'branch': return vector(feature.from) && vector(feature.to) && between(feature.growth);
    default: return false;
  }
}

export function validSpatialFrame(frame: SpatialFrame): boolean {
  if (!frame || typeof frame !== 'object') return false;
  const { centerX, centerY, spread, depth, activity, pulse, features } = frame;
  if (!between(centerX, -1, 1) || !between(centerY, -1, 1)
    || !between(spread) || !between(depth) || !between(activity) || !between(pulse)) return false;
  if (features === undefined) return true;
  if (!Array.isArray(features) || features.length > 64) return false;
  for (const feature of features) {
    if (!validFeature(feature)) return false;
  }
  return true;
}
