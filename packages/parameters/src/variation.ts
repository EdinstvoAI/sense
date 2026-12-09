import type { ParameterName, SemanticParameters } from './index.js';

export const VARYING_PARAMETER_NAMES = Object.freeze([
  'energy', 'valence', 'tension', 'warmth', 'depth',
  'density', 'organic', 'motion', 'complexity', 'rhythm',
] as const);

export type VaryingParameterName = typeof VARYING_PARAMETER_NAMES[number];

export interface VariationCoupling {
  readonly source: VaryingParameterName;
  readonly weight: number;
}

export interface VariationSpec {
  readonly maxAmplitude: Readonly<Record<VaryingParameterName, number>>;
  readonly rateHz: Readonly<Record<VaryingParameterName, number>>;
  readonly couplings: Readonly<Record<VaryingParameterName, readonly VariationCoupling[]>>;
}

export type MutableParameters = Record<ParameterName, number>;
export type VariationScratch = Record<VaryingParameterName, number>;

const TURN = 2 * Math.PI;
const GOLDEN_RATIO = 1.618033988749895;
const OSCILLATOR_DERIVATIVE_FACTOR = 0.65 + 0.35 / GOLDEN_RATIO;

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function hashSeed(seed: number, index: number): number {
  let value = ((seed ^ 0x811c9dc5) + Math.imul(index + 1, 0x9e3779b9)) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x85ebca6b) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35) >>> 0;
  return ((value ^ (value >>> 16)) >>> 0) / 0x100000000;
}

/**
 * Создаёт локальный рабочий буфер для неаллоцирующего расчёта variation.
 */
export function createVariationScratch(): VariationScratch {
  const scratch = {} as VariationScratch;
  for (const name of VARYING_PARAMETER_NAMES) {
    scratch[name] = 0;
  }
  return scratch;
}

/**
 * Плавная кривая масштабирования variation в [0, 1].
 * Сохраняет ноль в нуле, единицу в единице и мягкий старт около нуля.
 */
export function variationCurve(variation: number): number {
  const v = clamp01(variation);
  return v * v * (1.5 - 0.5 * v);
}

/**
 * Сужение области допустимого отклонения возле границ [0, 1].
 * На краях (0 и 1) равно 0, в центре (0.5) равно 1.
 */
export function boundaryMargin(baseValue: number): number {
  const b = clamp01(baseValue);
  return 4 * b * (1 - b);
}

function primaryOscillator(seed: number, index: number, rateHz: number, sessionSeconds: number): number {
  const phaseA = hashSeed(seed, index * 2) * TURN;
  const phaseB = hashSeed(seed, index * 2 + 1) * TURN;
  const t = Number.isFinite(sessionSeconds) && sessionSeconds > 0 ? sessionSeconds : 0;
  const r = Number.isFinite(rateHz) && rateHz > 0 ? rateHz : 0;
  const w1 = TURN * r;
  const w2 = w1 / GOLDEN_RATIO;
  return 0.65 * Math.sin(w1 * t + phaseA) + 0.35 * Math.sin(w2 * t + phaseB);
}

/**
 * Вычисляет строгую верхнюю оценку скорости автономного изменения параметра
 * при постоянной базе (в единицах/с) с учётом частот всех связанных источников,
 * кривой variation и сужения у границ [0, 1].
 */
export function maxVariationRate(
  spec: VariationSpec,
  name: VaryingParameterName,
  baseValue = 0.5,
  variation = 1,
): number {
  const amplitude = Math.min(0.25, Math.max(0, spec.maxAmplitude[name]));
  const couplings = spec.couplings[name];
  let weightedRate = Math.max(0, spec.rateHz[name]);
  let norm = 1;
  for (let i = 0; i < couplings.length; i += 1) {
    const { source, weight } = couplings[i];
    const absWeight = Math.abs(weight);
    weightedRate += absWeight * Math.max(0, spec.rateHz[source]);
    norm += absWeight;
  }
  const effectiveRate = weightedRate / norm;
  return amplitude * TURN * OSCILLATOR_DERIVATIVE_FACTOR * effectiveRate
    * variationCurve(variation) * boundaryMargin(baseValue);
}

/**
 * Вычисляет верхнюю оценку скорости изменения эффективного параметра во время
 * плавного перехода базы и/или variation длительностью duration секунд.
 */
export function maxTransitionVariationRate(
  spec: VariationSpec,
  name: VaryingParameterName,
  fromBase: number,
  toBase: number,
  fromVariation: number,
  toVariation: number,
  duration: number,
): number {
  const steadyMax = maxVariationRate(spec, name, 0.5, Math.max(clamp01(fromVariation), clamp01(toVariation)));
  if (!Number.isFinite(duration) || duration <= 0) return Number.POSITIVE_INFINITY;
  const maxSmoothDeriv = 1.5 / duration;
  const deltaBase = Math.abs(clamp01(toBase) - clamp01(fromBase));
  const deltaVar = Math.abs(clamp01(toVariation) - clamp01(fromVariation));
  const amplitude = Math.min(0.25, Math.max(0, spec.maxAmplitude[name]));
  // Производная 4b(1-b) ограничена 4, производная variationCurve ограничена 1.5.
  return deltaBase * maxSmoothDeriv * (1 + 4 * amplitude)
    + amplitude * 1.5 * deltaVar * maxSmoothDeriv
    + steadyMax;
}

/**
 * Записывает эффективные параметры с учётом автономного дрейфа variation
 * без выделения новых объектов при передаче scratch, не изменяя исходную базу.
 */
export function writeEffectiveParameters(
  base: SemanticParameters,
  spec: VariationSpec,
  seed: number,
  sessionSeconds: number,
  output: MutableParameters,
  scratch?: VariationScratch,
): void {
  const v = clamp01(base.variation);
  output.variation = v;
  if (v <= 0) {
    for (const name of VARYING_PARAMETER_NAMES) {
      output[name] = clamp01(base[name]);
    }
    return;
  }

  const curve = variationCurve(v);
  const rawSignals = scratch ?? createVariationScratch();
  for (let i = 0; i < VARYING_PARAMETER_NAMES.length; i += 1) {
    const name = VARYING_PARAMETER_NAMES[i];
    rawSignals[name] = primaryOscillator(seed, i, spec.rateHz[name], sessionSeconds);
  }

  for (const name of VARYING_PARAMETER_NAMES) {
    const couplings = spec.couplings[name];
    let weighted = rawSignals[name];
    let norm = 1;
    for (let i = 0; i < couplings.length; i += 1) {
      const { source, weight } = couplings[i];
      weighted += weight * rawSignals[source];
      norm += Math.abs(weight);
    }
    const signal = weighted / norm;
    const baseValue = clamp01(base[name]);
    const amplitude = Math.min(0.25, Math.max(0, spec.maxAmplitude[name]));
    const delta = curve * amplitude * boundaryMargin(baseValue) * signal;
    output[name] = clamp01(baseValue + delta);
  }
}

/**
 * Возвращает неизменяемый снимок эффективных параметров в момент sessionSeconds.
 */
export function sampleVariation(
  base: SemanticParameters,
  spec: VariationSpec,
  seed: number,
  sessionSeconds: number,
): SemanticParameters {
  const result = {} as MutableParameters;
  writeEffectiveParameters(base, spec, seed, sessionSeconds, result);
  return Object.freeze(result);
}
