import { PARAMETER_NAMES, writeEffectiveParameters } from '../../parameters/src/index.js';
import type {
  MutableParameters,
  ParameterName,
  SemanticParameters,
  VariationSpec,
} from '../../parameters/src/index.js';
import type { ProfileId } from '../../scenes/src/index.js';

export interface GraphicsProfileTargets {
  readonly fieldContrast: number;
  readonly blurDepth: number;
  readonly refraction: number;
  readonly layerSeparation: number;
  readonly formSoftness: number;
  readonly warpAmount: number;
  readonly elementDensity: number;
  readonly motionSpeed: number;
  readonly pulseAmplitude: number;
  readonly paletteTemperature: number;
  readonly paletteLuminance: number;
  readonly accentSaturation: number;
  readonly grainAmount: number;
}

export interface AudioProfileTargets {
  readonly baseFrequencyHz: number;
  readonly harmonicRichness: number;
  readonly harmonicSpread: number;
  readonly filterCutoffHz: number;
  readonly filterResonance: number;
  readonly textureNoiseGain: number;
  readonly envelopeAttackSec: number;
  readonly envelopeReleaseSec: number;
  readonly pulseDepth: number;
  readonly stereoWidth: number;
  readonly reverbMix: number;
  readonly masterGain: number;
}

export interface ProfileMatrixEvaluation {
  readonly profile: ProfileId;
  readonly effective: SemanticParameters;
  readonly graphics: GraphicsProfileTargets;
  readonly audio: AudioProfileTargets;
}

export type MutableGraphicsTargets = { -readonly [K in keyof GraphicsProfileTargets]: GraphicsProfileTargets[K] };
export type MutableAudioTargets = { -readonly [K in keyof AudioProfileTargets]: AudioProfileTargets[K] };

interface ProfileWeights {
  readonly baseFreqRangeHz: readonly [number, number];
  readonly cutoffRangeHz: readonly [number, number];
  readonly baseContrast: number;
  readonly baseBlur: number;
  readonly baseRefraction: number;
  readonly baseWarp: number;
  readonly baseSoftness: number;
  readonly baseSpeed: number;
  readonly harmonicBias: number;
  readonly noiseBias: number;
  readonly resonanceBias: number;
  readonly reverbBias: number;
  readonly gammaEnergy: number;
  readonly gammaDensity: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return (min + max) * 0.5;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function smooth01(value: number): number {
  const x = clamp01(value);
  return x * x * (3 - 2 * x);
}

function logMix(minHz: number, maxHz: number, ratio: number): number {
  const r = clamp01(ratio);
  return minHz * Math.pow(maxHz / minHz, r);
}

function freezeSpec(spec: VariationSpec): VariationSpec {
  const frozenCouplings = {} as Record<keyof VariationSpec['couplings'], readonly { readonly source: keyof VariationSpec['couplings']; readonly weight: number }[]>;
  for (const key of Object.keys(spec.couplings) as Array<keyof VariationSpec['couplings']>) {
    frozenCouplings[key] = Object.freeze(spec.couplings[key].map((item) => Object.freeze({ ...item })));
  }
  return Object.freeze({
    maxAmplitude: Object.freeze({ ...spec.maxAmplitude }),
    rateHz: Object.freeze({ ...spec.rateHz }),
    couplings: Object.freeze(frozenCouplings),
  });
}

const variationSpecsData: Readonly<Record<ProfileId, VariationSpec>> = {
  fluid: freezeSpec({
    maxAmplitude: Object.freeze({
      energy: 0.10, valence: 0.08, tension: 0.09, warmth: 0.08, depth: 0.14,
      density: 0.11, organic: 0.12, motion: 0.15, complexity: 0.10, rhythm: 0.09,
    }),
    rateHz: Object.freeze({
      energy: 0.045, valence: 0.032, tension: 0.040, warmth: 0.035, depth: 0.055,
      density: 0.048, organic: 0.052, motion: 0.062, complexity: 0.044, rhythm: 0.050,
    }),
    couplings: Object.freeze({
      energy: [{ source: 'motion', weight: 0.25 }, { source: 'density', weight: 0.15 }],
      valence: [{ source: 'warmth', weight: 0.30 }, { source: 'tension', weight: -0.20 }],
      tension: [{ source: 'energy', weight: 0.20 }, { source: 'valence', weight: -0.25 }],
      warmth: [{ source: 'valence', weight: 0.25 }],
      depth: [{ source: 'motion', weight: 0.20 }],
      density: [{ source: 'complexity', weight: 0.25 }],
      organic: [{ source: 'motion', weight: 0.20 }],
      motion: [{ source: 'energy', weight: 0.25 }, { source: 'depth', weight: 0.15 }],
      complexity: [{ source: 'density', weight: 0.20 }],
      rhythm: [{ source: 'motion', weight: 0.20 }],
    }),
  }),
  geometric: freezeSpec({
    maxAmplitude: Object.freeze({
      energy: 0.08, valence: 0.07, tension: 0.08, warmth: 0.07, depth: 0.10,
      density: 0.09, organic: 0.08, motion: 0.10, complexity: 0.10, rhythm: 0.12,
    }),
    rateHz: Object.freeze({
      energy: 0.040, valence: 0.030, tension: 0.045, warmth: 0.030, depth: 0.042,
      density: 0.044, organic: 0.036, motion: 0.050, complexity: 0.046, rhythm: 0.060,
    }),
    couplings: Object.freeze({
      energy: [{ source: 'rhythm', weight: 0.25 }],
      valence: [{ source: 'warmth', weight: 0.25 }],
      tension: [{ source: 'complexity', weight: 0.20 }, { source: 'valence', weight: -0.20 }],
      warmth: [{ source: 'valence', weight: 0.20 }],
      depth: [{ source: 'complexity', weight: 0.20 }],
      density: [{ source: 'rhythm', weight: 0.20 }],
      organic: [{ source: 'motion', weight: 0.15 }],
      motion: [{ source: 'rhythm', weight: 0.30 }],
      complexity: [{ source: 'density', weight: 0.25 }],
      rhythm: [{ source: 'motion', weight: 0.25 }],
    }),
  }),
  organic: freezeSpec({
    maxAmplitude: Object.freeze({
      energy: 0.11, valence: 0.09, tension: 0.10, warmth: 0.10, depth: 0.12,
      density: 0.12, organic: 0.14, motion: 0.13, complexity: 0.12, rhythm: 0.09,
    }),
    rateHz: Object.freeze({
      energy: 0.042, valence: 0.034, tension: 0.038, warmth: 0.036, depth: 0.048,
      density: 0.050, organic: 0.058, motion: 0.054, complexity: 0.046, rhythm: 0.044,
    }),
    couplings: Object.freeze({
      energy: [{ source: 'organic', weight: 0.20 }, { source: 'motion', weight: 0.20 }],
      valence: [{ source: 'warmth', weight: 0.30 }],
      tension: [{ source: 'valence', weight: -0.25 }],
      warmth: [{ source: 'valence', weight: 0.25 }],
      depth: [{ source: 'organic', weight: 0.25 }],
      density: [{ source: 'complexity', weight: 0.30 }],
      organic: [{ source: 'depth', weight: 0.20 }],
      motion: [{ source: 'organic', weight: 0.25 }],
      complexity: [{ source: 'density', weight: 0.25 }],
      rhythm: [{ source: 'energy', weight: 0.20 }],
    }),
  }),
  atmospheric: freezeSpec({
    maxAmplitude: Object.freeze({
      energy: 0.09, valence: 0.08, tension: 0.08, warmth: 0.10, depth: 0.16,
      density: 0.11, organic: 0.10, motion: 0.11, complexity: 0.09, rhythm: 0.07,
    }),
    rateHz: Object.freeze({
      energy: 0.030, valence: 0.025, tension: 0.032, warmth: 0.028, depth: 0.045,
      density: 0.038, organic: 0.040, motion: 0.042, complexity: 0.034, rhythm: 0.036,
    }),
    couplings: Object.freeze({
      energy: [{ source: 'depth', weight: 0.20 }],
      valence: [{ source: 'warmth', weight: 0.35 }],
      tension: [{ source: 'valence', weight: -0.20 }],
      warmth: [{ source: 'valence', weight: 0.30 }],
      depth: [{ source: 'density', weight: 0.20 }],
      density: [{ source: 'depth', weight: 0.25 }],
      organic: [{ source: 'motion', weight: 0.20 }],
      motion: [{ source: 'depth', weight: 0.20 }],
      complexity: [{ source: 'density', weight: 0.20 }],
      rhythm: [{ source: 'energy', weight: 0.15 }],
    }),
  }),
  abstract: freezeSpec({
    maxAmplitude: Object.freeze({
      energy: 0.12, valence: 0.10, tension: 0.12, warmth: 0.10, depth: 0.12,
      density: 0.12, organic: 0.12, motion: 0.13, complexity: 0.14, rhythm: 0.11,
    }),
    rateHz: Object.freeze({
      energy: 0.050, valence: 0.040, tension: 0.052, warmth: 0.040, depth: 0.048,
      density: 0.052, organic: 0.050, motion: 0.058, complexity: 0.056, rhythm: 0.054,
    }),
    couplings: Object.freeze({
      energy: [{ source: 'tension', weight: 0.20 }, { source: 'motion', weight: 0.20 }],
      valence: [{ source: 'warmth', weight: 0.25 }, { source: 'tension', weight: -0.20 }],
      tension: [{ source: 'complexity', weight: 0.25 }],
      warmth: [{ source: 'valence', weight: 0.20 }],
      depth: [{ source: 'complexity', weight: 0.20 }],
      density: [{ source: 'energy', weight: 0.20 }],
      organic: [{ source: 'complexity', weight: 0.20 }],
      motion: [{ source: 'energy', weight: 0.25 }],
      complexity: [{ source: 'tension', weight: 0.20 }],
      rhythm: [{ source: 'motion', weight: 0.20 }],
    }),
  }),
  particle: freezeSpec({
    maxAmplitude: Object.freeze({
      energy: 0.12, valence: 0.08, tension: 0.10, warmth: 0.08, depth: 0.13,
      density: 0.15, organic: 0.11, motion: 0.15, complexity: 0.12, rhythm: 0.12,
    }),
    rateHz: Object.freeze({
      energy: 0.055, valence: 0.035, tension: 0.048, warmth: 0.034, depth: 0.052,
      density: 0.062, organic: 0.046, motion: 0.068, complexity: 0.052, rhythm: 0.060,
    }),
    couplings: Object.freeze({
      energy: [{ source: 'motion', weight: 0.30 }, { source: 'density', weight: 0.20 }],
      valence: [{ source: 'warmth', weight: 0.25 }],
      tension: [{ source: 'energy', weight: 0.20 }],
      warmth: [{ source: 'valence', weight: 0.25 }],
      depth: [{ source: 'density', weight: 0.20 }],
      density: [{ source: 'energy', weight: 0.25 }],
      organic: [{ source: 'motion', weight: 0.20 }],
      motion: [{ source: 'energy', weight: 0.30 }, { source: 'rhythm', weight: 0.20 }],
      complexity: [{ source: 'density', weight: 0.25 }],
      rhythm: [{ source: 'motion', weight: 0.25 }],
    }),
  }),
  resonance: freezeSpec({
    maxAmplitude: Object.freeze({
      energy: 0.10, valence: 0.08, tension: 0.11, warmth: 0.09, depth: 0.12,
      density: 0.10, organic: 0.09, motion: 0.10, complexity: 0.11, rhythm: 0.14,
    }),
    rateHz: Object.freeze({
      energy: 0.042, valence: 0.032, tension: 0.048, warmth: 0.034, depth: 0.044,
      density: 0.042, organic: 0.038, motion: 0.046, complexity: 0.046, rhythm: 0.064,
    }),
    couplings: Object.freeze({
      energy: [{ source: 'rhythm', weight: 0.25 }],
      valence: [{ source: 'warmth', weight: 0.25 }, { source: 'tension', weight: -0.25 }],
      tension: [{ source: 'rhythm', weight: 0.20 }, { source: 'valence', weight: -0.20 }],
      warmth: [{ source: 'valence', weight: 0.25 }],
      depth: [{ source: 'rhythm', weight: 0.15 }],
      density: [{ source: 'complexity', weight: 0.25 }],
      organic: [{ source: 'complexity', weight: 0.15 }],
      motion: [{ source: 'rhythm', weight: 0.25 }],
      complexity: [{ source: 'tension', weight: 0.20 }],
      rhythm: [{ source: 'energy', weight: 0.25 }, { source: 'tension', weight: 0.15 }],
    }),
  }),
};

export const PROFILE_VARIATION_SPECS: Readonly<Record<ProfileId, VariationSpec>> = Object.freeze(variationSpecsData);

const PROFILE_WEIGHTS: Readonly<Record<ProfileId, ProfileWeights>> = Object.freeze({
  fluid: {
    baseFreqRangeHz: [98, 220],
    cutoffRangeHz: [320, 2600],
    baseContrast: 0.42,
    baseBlur: 0.52,
    baseRefraction: 0.46,
    baseWarp: 0.56,
    baseSoftness: 0.72,
    baseSpeed: 0.34,
    harmonicBias: 0.62,
    noiseBias: 0.26,
    resonanceBias: 0.32,
    reverbBias: 0.58,
    gammaEnergy: 1.15,
    gammaDensity: 0.90,
  },
  geometric: {
    baseFreqRangeHz: [130.81, 293.66],
    cutoffRangeHz: [420, 3400],
    baseContrast: 0.58,
    baseBlur: 0.28,
    baseRefraction: 0.58,
    baseWarp: 0.18,
    baseSoftness: 0.44,
    baseSpeed: 0.36,
    harmonicBias: 0.84,
    noiseBias: 0.10,
    resonanceBias: 0.45,
    reverbBias: 0.44,
    gammaEnergy: 1.05,
    gammaDensity: 1.10,
  },
  organic: {
    baseFreqRangeHz: [110, 246.94],
    cutoffRangeHz: [360, 2900],
    baseContrast: 0.48,
    baseBlur: 0.44,
    baseRefraction: 0.42,
    baseWarp: 0.62,
    baseSoftness: 0.68,
    baseSpeed: 0.30,
    harmonicBias: 0.70,
    noiseBias: 0.22,
    resonanceBias: 0.38,
    reverbBias: 0.55,
    gammaEnergy: 1.10,
    gammaDensity: 0.95,
  },
  atmospheric: {
    baseFreqRangeHz: [73.42, 164.81],
    cutoffRangeHz: [260, 2000],
    baseContrast: 0.34,
    baseBlur: 0.74,
    baseRefraction: 0.36,
    baseWarp: 0.42,
    baseSoftness: 0.86,
    baseSpeed: 0.22,
    harmonicBias: 0.58,
    noiseBias: 0.30,
    resonanceBias: 0.24,
    reverbBias: 0.76,
    gammaEnergy: 1.25,
    gammaDensity: 0.85,
  },
  abstract: {
    baseFreqRangeHz: [116.54, 277.18],
    cutoffRangeHz: [380, 3200],
    baseContrast: 0.54,
    baseBlur: 0.42,
    baseRefraction: 0.64,
    baseWarp: 0.50,
    baseSoftness: 0.56,
    baseSpeed: 0.38,
    harmonicBias: 0.74,
    noiseBias: 0.20,
    resonanceBias: 0.42,
    reverbBias: 0.52,
    gammaEnergy: 1.00,
    gammaDensity: 1.00,
  },
  particle: {
    baseFreqRangeHz: [146.83, 329.63],
    cutoffRangeHz: [450, 3600],
    baseContrast: 0.52,
    baseBlur: 0.36,
    baseRefraction: 0.48,
    baseWarp: 0.46,
    baseSoftness: 0.60,
    baseSpeed: 0.44,
    harmonicBias: 0.66,
    noiseBias: 0.24,
    resonanceBias: 0.36,
    reverbBias: 0.54,
    gammaEnergy: 1.08,
    gammaDensity: 0.92,
  },
  resonance: {
    baseFreqRangeHz: [87.31, 196.0],
    cutoffRangeHz: [300, 2800],
    baseContrast: 0.50,
    baseBlur: 0.40,
    baseRefraction: 0.54,
    baseWarp: 0.32,
    baseSoftness: 0.64,
    baseSpeed: 0.32,
    harmonicBias: 0.88,
    noiseBias: 0.12,
    resonanceBias: 0.68,
    reverbBias: 0.64,
    gammaEnergy: 1.12,
    gammaDensity: 1.05,
  },
});

/**
 * Вычисляет графические и акустические характеристики профиля на основе
 * эффективных значений 11 параметров и сглаживания конфликтующих сочетаний.
 */
export function writeProfileTargets(
  profile: ProfileId,
  p: SemanticParameters,
  graphics: MutableGraphicsTargets,
  audio: MutableAudioTargets,
): void {
  const w = PROFILE_WEIGHTS[profile];
  const energyCurve = Math.pow(clamp01(p.energy), w.gammaEnergy);
  const densityCurve = Math.pow(clamp01(p.density), w.gammaDensity);
  const tensionSmooth = smooth01(p.tension);
  const organicSmooth = smooth01(p.organic);
  const depthSmooth = smooth01(p.depth);

  // Конфликт density=1 + depth=0: при малой глубине мягкость и разнос слоёв удерживаются от каши.
  const clarityDamping = 0.65 + 0.35 * depthSmooth;
  // Конфликт energy=1 + tension=0: яркость и насыщенность есть, но без резкого диссонанса и мерцания.
  const calmEnergy = energyCurve * (1 - 0.55 * tensionSmooth);

  graphics.fieldContrast = clampRange(
    w.baseContrast * (0.62 + 0.45 * energyCurve + 0.24 * tensionSmooth + 0.12 * p.complexity - 0.10 * p.depth),
    0.15,
    0.92,
  );
  graphics.blurDepth = clampRange(
    w.baseBlur * (0.45 + 0.72 * depthSmooth + 0.16 * p.warmth - 0.18 * p.tension + 0.08 * p.organic - 0.06 * p.rhythm),
    0.12,
    0.95,
  );
  graphics.refraction = clampRange(
    w.baseRefraction * (0.40 + 0.50 * p.complexity + 0.35 * tensionSmooth + 0.20 * p.depth - 0.12 * p.organic + 0.10 * p.rhythm),
    0.10,
    0.92,
  );
  graphics.layerSeparation = clampRange(
    0.14 + 0.58 * depthSmooth + 0.16 * p.complexity + 0.10 * p.density * clarityDamping - 0.06 * p.tension,
    0.10,
    0.95,
  );
  graphics.formSoftness = clampRange(
    w.baseSoftness * (0.55 + 0.45 * organicSmooth + 0.20 * p.warmth + 0.12 * p.depth - 0.24 * tensionSmooth - 0.12 * p.rhythm),
    0.18,
    0.96,
  );
  graphics.warpAmount = clampRange(
    w.baseWarp * (0.28 + 0.65 * organicSmooth + 0.32 * p.motion + 0.22 * p.energy + 0.14 * p.complexity - 0.08 * (1 - p.rhythm) * 0.2),
    0.05,
    0.95,
  );
  graphics.elementDensity = clampRange(
    0.15 + 0.62 * densityCurve * clarityDamping + 0.18 * p.complexity + 0.08 * p.energy,
    0.12,
    0.95,
  );
  // Конфликт energy=0 + motion=1: скорость сохраняется, но амплитуда и контраст остаются мягкими.
  graphics.motionSpeed = clampRange(
    w.baseSpeed * (0.20 + 1.15 * p.motion + 0.35 * energyCurve + 0.25 * p.rhythm + 0.12 * p.complexity),
    0.04,
    1.10,
  );
  // Безопасный потолок пульсации без агрессивного мерцания.
  graphics.pulseAmplitude = clampRange(
    0.04 + 0.26 * p.rhythm + 0.16 * p.energy + 0.12 * tensionSmooth - 0.06 * calmEnergy * 0.2,
    0.03,
    0.58,
  );
  // Конфликт valence=0 + warmth=1: тёмный тон сохраняет тёплую цветовую температуру.
  graphics.paletteTemperature = clampRange(
    0.12 + 0.76 * p.warmth + 0.08 * p.valence - 0.08 * tensionSmooth + 0.06 * p.organic,
    0.05,
    0.95,
  );
  graphics.paletteLuminance = clampRange(
    0.24 + 0.56 * smooth01(p.valence) + 0.10 * p.warmth + 0.08 * energyCurve - 0.12 * tensionSmooth,
    0.18,
    0.92,
  );
  graphics.accentSaturation = clampRange(
    0.22 + 0.36 * energyCurve + 0.20 * tensionSmooth + 0.12 * p.valence + 0.08 * p.rhythm,
    0.18,
    0.88,
  );
  graphics.grainAmount = clampRange(
    0.015 + 0.025 * p.organic + 0.012 * p.depth + 0.008 * p.density,
    0.01,
    0.06,
  );

  // Акустическая модель: многослойные гармоники/резонансы + мягкий фильтрованный воздух.
  const pitchIndex = clamp01(
    0.42 * p.valence + 0.28 * energyCurve + 0.18 * tensionSmooth - 0.20 * p.warmth - 0.12 * p.depth + 0.08 * p.rhythm + 0.18,
  );
  audio.baseFrequencyHz = logMix(w.baseFreqRangeHz[0], w.baseFreqRangeHz[1], pitchIndex);

  audio.harmonicRichness = clampRange(
    w.harmonicBias * (0.45 + 0.35 * p.complexity + 0.22 * energyCurve + 0.14 * p.warmth + 0.10 * p.rhythm),
    0.22,
    0.96,
  );
  // При высоком energy и низком tension расстройка остаётся консонантной.
  audio.harmonicSpread = clampRange(
    0.08 + 0.48 * tensionSmooth + 0.24 * p.complexity + 0.14 * p.organic - 0.10 * p.valence,
    0.05,
    0.92,
  );

  const cutoffRatio = clamp01(
    0.34 * energyCurve + 0.26 * p.valence + 0.22 * (1 - p.warmth) + 0.14 * p.motion + 0.12 * tensionSmooth - 0.14 * p.depth + 0.16,
  );
  audio.filterCutoffHz = logMix(w.cutoffRangeHz[0], w.cutoffRangeHz[1], cutoffRatio);

  audio.filterResonance = clampRange(
    w.resonanceBias * (0.50 + 0.45 * tensionSmooth + 0.25 * p.rhythm + 0.18 * p.complexity - 0.15 * p.organic),
    0.12,
    0.82,
  );
  // Текстурный шум всегда мягче гармонического ядра, не превращается в голый шум.
  audio.textureNoiseGain = clampRange(
    w.noiseBias * (0.30 + 0.42 * densityCurve + 0.30 * p.organic + 0.20 * p.motion - 0.14 * p.rhythm),
    0.03,
    0.36,
  );
  audio.envelopeAttackSec = clampRange(
    0.08 + 0.55 * p.organic + 0.35 * p.depth - 0.28 * p.rhythm - 0.18 * tensionSmooth,
    0.06,
    1.10,
  );
  audio.envelopeReleaseSec = clampRange(
    0.25 + 0.90 * p.depth + 0.45 * p.organic - 0.30 * p.rhythm,
    0.20,
    1.80,
  );
  audio.pulseDepth = clampRange(
    0.05 + 0.48 * p.rhythm + 0.18 * p.motion + 0.12 * energyCurve,
    0.04,
    0.76,
  );
  audio.stereoWidth = clampRange(
    0.18 + 0.58 * depthSmooth + 0.18 * p.motion + 0.10 * p.density,
    0.15,
    0.95,
  );
  audio.reverbMix = clampRange(
    w.reverbBias * (0.35 + 0.62 * depthSmooth + 0.15 * p.valence - 0.18 * p.rhythm),
    0.15,
    0.85,
  );
  audio.masterGain = clampRange(
    0.10 + 0.14 * energyCurve + 0.04 * densityCurve + 0.02 * p.rhythm - 0.02 * p.depth,
    0.08,
    0.28,
  );
}

/**
 * Вычисляет эффективные параметры (с учётом variation) и оба набора целей для заданного профиля.
 */
export function evaluateProfileMatrix(
  profile: ProfileId,
  base: SemanticParameters,
  seed: number,
  sessionSeconds: number,
): ProfileMatrixEvaluation {
  const effective = {} as MutableParameters;
  writeEffectiveParameters(base, PROFILE_VARIATION_SPECS[profile], seed, sessionSeconds, effective);
  for (const name of PARAMETER_NAMES) {
    effective[name] = clamp01(effective[name]);
  }
  const frozenEffective = Object.freeze(effective) as SemanticParameters;
  const graphics = {} as MutableGraphicsTargets;
  const audio = {} as MutableAudioTargets;
  writeProfileTargets(profile, frozenEffective, graphics, audio);
  return Object.freeze({
    profile,
    effective: frozenEffective,
    graphics: Object.freeze(graphics),
    audio: Object.freeze(audio),
  });
}

export function parameterNamesList(): readonly ParameterName[] {
  return PARAMETER_NAMES;
}
