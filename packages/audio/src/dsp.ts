import { AUDIO_LIMITS } from './types.js';
import type { ParameterTransition, SemanticParameters, SessionSeconds } from './types.js';

/**
 * Детерминированный 32-битный PRNG (xorshift32) без аллокаций.
 */
export interface SeededNoiseRng {
  nextUnit(): number;   // [0, 1)
  nextBipolar(): number; // [-1, 1]
  reset(seed: number): void;
}

export function createSeededNoiseRng(seed: number): SeededNoiseRng {
  let state = (seed >>> 0) || 0x9e3779b9;
  return {
    nextUnit(): number {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 4294967296;
    },
    nextBipolar(): number {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return ((state >>> 0) / 2147483648) - 1;
    },
    reset(nextSeed: number): void {
      state = (nextSeed >>> 0) || 0x9e3779b9;
    },
  };
}

/**
 * Генератор белого, розового (Paul Kellet) и коричневого (leaky integrator + DC guard) шума.
 * Нулевые аллокации при вызове next*.
 */
export interface NoiseBank {
  white(): number;
  pink(): number;
  brown(): number;
  reset(seed: number): void;
}

export function createNoiseBank(seed: number): NoiseBank {
  const rng = createSeededNoiseRng(seed);
  // Состояние 7-полюсного фильтра Paul Kellet для розового шума.
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  // Состояние коричневого шума с утечкой (исключает дрейф на 30+ минутах).
  let brownState = 0;

  return {
    white(): number {
      return rng.nextBipolar();
    },

    pink(): number {
      const w = rng.nextBipolar();
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      const out = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
      return out;
    },

    brown(): number {
      const w = rng.nextBipolar();
      // Leaky integrator: коэффициент 0.985 удерживает сигнал стабильным на 30+ минутах.
      brownState = brownState * 0.985 + w * 0.095;
      if (brownState > 1) brownState = 1;
      else if (brownState < -1) brownState = -1;
      return brownState;
    },

    reset(nextSeed: number): void {
      rng.reset(nextSeed);
      b0 = 0; b1 = 0; b2 = 0; b3 = 0; b4 = 0; b5 = 0; b6 = 0;
      brownState = 0;
    },
  };
}

export type OscillatorWaveform = 'sine' | 'triangle' | 'saw';

export interface Oscillator {
  next(freqHz: number, waveform: OscillatorWaveform, phaseMod?: number): number;
  reset(initialPhase?: number): void;
}

function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

/**
 * Фазово-стабильный осциллятор (фаза всегда нормализована в [0, 1),
 * что предотвращает потерю точности float за 30+ минут исполнения).
 */
export function createOscillator(sampleRate: number, initialPhase = 0): Oscillator {
  const invSr = 1 / Math.max(AUDIO_LIMITS.minSampleRate, sampleRate);
  let phase = ((initialPhase % 1) + 1) % 1;

  return {
    next(freqHz: number, waveform: OscillatorWaveform, phaseMod = 0): number {
      const safeFreq = Number.isFinite(freqHz) ? freqHz : 110;
      const safeMod = Number.isFinite(phaseMod) ? phaseMod : 0;
      const clampedFreq = Math.max(0.01, Math.min(safeFreq, sampleRate * 0.45));
      const dt = clampedFreq * invSr;
      const p = (((phase + safeMod) % 1) + 1) % 1;

      let sample = 0;
      if (waveform === 'sine') {
        sample = Math.sin(p * Math.PI * 2);
      } else if (waveform === 'triangle') {
        sample = 1 - 4 * Math.abs(Math.round(p - 0.25) - (p - 0.25));
      } else {
        // Band-limited saw (PolyBLEP)
        sample = 2 * p - 1 - polyBlep(p, dt);
      }

      phase += dt;
      if (phase >= 1) phase -= Math.floor(phase);
      return sample;
    },

    reset(nextPhase = 0): void {
      phase = ((nextPhase % 1) + 1) % 1;
    },
  };
}

export type FilterMode = 'lowpass' | 'bandpass' | 'highpass';

export interface StateVariableFilter {
  process(input: number, cutoffHz: number, q: number, mode: FilterMode): number;
  reset(): void;
}

/**
 * 2-полюсный TPT State-Variable Filter (Andrew Simper / Cytomic),
 * безусловно устойчивый при модуляции частоты и ограниченном Q.
 */
export function createStateVariableFilter(sampleRate: number): StateVariableFilter {
  const sr = Math.max(AUDIO_LIMITS.minSampleRate, sampleRate);
  const maxCutoff = sr * AUDIO_LIMITS.maxFilterNyquistRatio;
  let ic1eq = 0;
  let ic2eq = 0;

  return {
    process(input: number, cutoffHz: number, q: number, mode: FilterMode): number {
      if (!Number.isFinite(input)) {
        ic1eq = 0;
        ic2eq = 0;
        return 0;
      }
      const safeCutoff = Number.isFinite(cutoffHz) ? cutoffHz : 1000;
      const safeQIn = Number.isFinite(q) ? q : 0.707;
      const fc = Math.max(AUDIO_LIMITS.minFilterHz, Math.min(safeCutoff, maxCutoff));
      const safeQ = Math.max(0.5, Math.min(safeQIn, AUDIO_LIMITS.maxFilterQ));
      const g = Math.tan((Math.PI * fc) / sr);
      const k = 1 / safeQ;
      const a1 = 1 / (1 + g * (g + k));
      const a2 = g * a1;
      const a3 = g * a2;

      const v3 = input - ic2eq;
      const v1 = a1 * ic1eq + a2 * v3;
      const v2 = ic2eq + a2 * ic1eq + a3 * v3;
      ic1eq = 2 * v1 - ic1eq;
      ic2eq = 2 * v2 - ic2eq;

      if (mode === 'bandpass') return v1;
      if (mode === 'highpass') return input - k * v1 - v2;
      return v2;
    },

    reset(): void {
      ic1eq = 0;
      ic2eq = 0;
    },
  };
}

/**
 * Экспоненциальный сглаживатель параметров (защита от щелчков при изменениях).
 */
export interface ParamSmoother {
  next(target: number): number;
  value(): number;
  reset(initial: number): void;
}

export function createParamSmoother(sampleRate: number, tauSeconds: number, initial = 0): ParamSmoother {
  const safeTau = Math.max(AUDIO_LIMITS.minRampSeconds, tauSeconds);
  const coeff = Math.exp(-1 / (Math.max(AUDIO_LIMITS.minSampleRate, sampleRate) * safeTau));
  const oneMinus = 1 - coeff;
  let current = initial;

  return {
    next(target: number): number {
      if (!Number.isFinite(target)) return current;
      current = current * coeff + target * oneMinus;
      return current;
    },
    value(): number {
      return current;
    },
    reset(value: number): void {
      current = value;
    },
  };
}

/**
 * Пространственный стерео-дилей/текстурный реверб с предвыделенными буферами (zero-alloc)
 * и жёстким ограничением обратной связи (feedback <= AUDIO_LIMITS.maxFeedbackGain).
 */
export interface SpatialDelay {
  processStereo(inL: number, inR: number, wet: number, feedback: number, damping: number): void;
  readonly outL: number;
  readonly outR: number;
  reset(): void;
}

export function createSpatialDelay(sampleRate: number): SpatialDelay {
  const sr = Math.max(AUDIO_LIMITS.minSampleRate, sampleRate);
  const lenL = Math.max(64, Math.min(Math.round(sr * 0.271), Math.round(sr * AUDIO_LIMITS.maxDelaySeconds)));
  const lenR = Math.max(64, Math.min(Math.round(sr * 0.347), Math.round(sr * AUDIO_LIMITS.maxDelaySeconds)));
  const bufL = new Float32Array(lenL);
  const bufR = new Float32Array(lenR);
  let idxL = 0;
  let idxR = 0;
  let dampL = 0;
  let dampR = 0;
  let curOutL = 0;
  let curOutR = 0;

  return {
    get outL(): number { return curOutL; },
    get outR(): number { return curOutR; },

    processStereo(inL: number, inR: number, wet: number, feedback: number, damping: number): void {
      const safeInL = Number.isFinite(inL) ? inL : 0;
      const safeInR = Number.isFinite(inR) ? inR : 0;
      const safeFb = Number.isFinite(feedback) ? Math.max(0, Math.min(feedback, AUDIO_LIMITS.maxFeedbackGain)) : 0;
      const safeWet = Number.isFinite(wet) ? Math.max(0, Math.min(wet, 0.85)) : 0;
      const safeDamp = Number.isFinite(damping) ? Math.max(0.05, Math.min(damping, 0.95)) : 0.5;

      const tapL = bufL[idxL];
      const tapR = bufR[idxR];

      // Демпфирующий LPF в цепи обратной связи предотвращает высокочастотный звон.
      dampL = dampL * safeDamp + tapL * (1 - safeDamp);
      dampR = dampR * safeDamp + tapR * (1 - safeDamp);

      // Лёгкий кросс-фидбек создаёт стерео-пространство с гарантированным затуханием (safeFb <= 0.72).
      bufL[idxL] = safeInL + (dampL * 0.72 + dampR * 0.28) * safeFb;
      bufR[idxR] = safeInR + (dampR * 0.72 + dampL * 0.28) * safeFb;

      idxL += 1;
      if (idxL >= lenL) idxL = 0;
      idxR += 1;
      if (idxR >= lenR) idxR = 0;

      curOutL = safeInL * (1 - safeWet * 0.45) + dampL * safeWet;
      curOutR = safeInR * (1 - safeWet * 0.45) + dampR * safeWet;
    },

    reset(): void {
      bufL.fill(0);
      bufR.fill(0);
      idxL = 0;
      idxR = 0;
      dampL = 0;
      dampR = 0;
      curOutL = 0;
      curOutR = 0;
    },
  };
}

/**
 * Плавная smoothstep-интерполяция семантических параметров по времени сессии (без аллокаций при передаче out).
 */
export function writeInterpolatedParameters(
  current: SemanticParameters,
  transition: ParameterTransition | null,
  at: SessionSeconds,
  out: Record<keyof SemanticParameters, number>,
): void {
  if (!transition || at <= transition.at) {
    const src = transition ? transition.from : current;
    out.energy = src.energy;
    out.valence = src.valence;
    out.tension = src.tension;
    out.warmth = src.warmth;
    out.depth = src.depth;
    out.density = src.density;
    out.organic = src.organic;
    out.motion = src.motion;
    out.complexity = src.complexity;
    out.rhythm = src.rhythm;
    out.variation = src.variation;
    return;
  }
  const end = transition.at + transition.duration;
  if (transition.duration <= 0 || at >= end) {
    const dst = transition.to;
    out.energy = dst.energy;
    out.valence = dst.valence;
    out.tension = dst.tension;
    out.warmth = dst.warmth;
    out.depth = dst.depth;
    out.density = dst.density;
    out.organic = dst.organic;
    out.motion = dst.motion;
    out.complexity = dst.complexity;
    out.rhythm = dst.rhythm;
    out.variation = dst.variation;
    return;
  }
  const raw = (at - transition.at) / transition.duration;
  const s = raw * raw * (3 - 2 * raw);
  const a = transition.from;
  const b = transition.to;
  out.energy = a.energy + (b.energy - a.energy) * s;
  out.valence = a.valence + (b.valence - a.valence) * s;
  out.tension = a.tension + (b.tension - a.tension) * s;
  out.warmth = a.warmth + (b.warmth - a.warmth) * s;
  out.depth = a.depth + (b.depth - a.depth) * s;
  out.density = a.density + (b.density - a.density) * s;
  out.organic = a.organic + (b.organic - a.organic) * s;
  out.motion = a.motion + (b.motion - a.motion) * s;
  out.complexity = a.complexity + (b.complexity - a.complexity) * s;
  out.rhythm = a.rhythm + (b.rhythm - a.rhythm) * s;
  out.variation = a.variation + (b.variation - a.variation) * s;
}
