import {
  createNoiseBank,
  createOscillator,
  createParamSmoother,
  createSpatialDelay,
  createStateVariableFilter,
} from './dsp.js';
import { createSafetyLimiter } from './limiter.js';
import type { SafetyLimiterStats } from './limiter.js';
import { AUDIO_LIMITS } from './types.js';
import type { AudioQualityProfile, SemanticParameters } from './types.js';

export const FOUNDATION_AUDIO_PROGRAM_ID = 'sense.audio.foundation.v1';

export interface TrustedAudioProgramSpec {
  readonly id: string;
  readonly baseFrequencyHz: number;
  readonly harmonicRatios: readonly number[];
  readonly noiseWeights: readonly [number, number, number]; // white, pink, brown
}

/**
 * Замкнутый реестр доверенных аудио-программ. Произвольный DSP-код извне запрещён.
 * Гармонический строй sense.audio.foundation.v1 — консонантный тёплый add9 / pentatonic pad
 * (тоника, квинта, октава, большая нона, верхняя квинта, воздушный обертон) без диссонансов.
 */
export const TRUSTED_AUDIO_PROGRAMS: Readonly<Record<string, TrustedAudioProgramSpec>> = Object.freeze({
  [FOUNDATION_AUDIO_PROGRAM_ID]: Object.freeze({
    id: FOUNDATION_AUDIO_PROGRAM_ID,
    baseFrequencyHz: 130.81, // C3 — тёплый комфортный регистр
    harmonicRatios: Object.freeze([1.0, 1.5, 2.0, 2.25, 3.0, 3.375]),
    noiseWeights: Object.freeze([0.008, 0.032, 0.065] as const),
  }),
});

export function isTrustedAudioProgram(programId: string): boolean {
  return Object.hasOwn(TRUSTED_AUDIO_PROGRAMS, programId);
}

export interface SenseAudioProcessor {
  /**
   * Синтезирует один квант (numFrames сэмплов) в предвыделенные буферы outL/outR.
   * Строго zero-alloc: не создаёт объектов и массивов внутри вызова.
   */
  processBlock(
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number,
    params: SemanticParameters,
    quality: AudioQualityProfile,
    masterGain?: number,
  ): boolean;
  triggerFailSafeMute(): void;
  recoverFromFailSafe(): void;
  limiterStats(): SafetyLimiterStats;
  reset(seed: number): void;
}

/**
 * Процедурный медитативный синтезатор фундамента звуковой подсистемы (sense.audio.foundation.v1):
 * - тёплые консонантные sine/triangle пэд-голоса без агрессивной пилы и резкого FM;
 * - 4 несоизмеримых сверхмедленных модулятора (периоды ~13, 21, 34, 55 с) + плавный random walk,
 *   исключающие слышимое зацикливание;
 * - мягкий тёплый SVF-фильтр (Q <= 1.35) + тихий тёплый атмосферный шум + пространственный дилей + SafetyLimiter.
 */
export function createSenseAudioProcessor(
  programId: string,
  sampleRate: number,
  seed: number,
): SenseAudioProcessor {
  const spec = TRUSTED_AUDIO_PROGRAMS[programId] ?? TRUSTED_AUDIO_PROGRAMS[FOUNDATION_AUDIO_PROGRAM_ID];
  const sr = Math.max(AUDIO_LIMITS.minSampleRate, Math.min(sampleRate, AUDIO_LIMITS.maxSampleRate));

  const noise = createNoiseBank(seed);
  const driftNoise = createNoiseBank(seed ^ 0x51a7f3);
  const oscs = Array.from({ length: AUDIO_LIMITS.maxOscillators }, (_, idx) =>
    createOscillator(sr, ((seed + idx * 137) % 1000) / 1000),
  );
  // 4 несоизмеримых сверхмедленных модулятора (иррациональные отношения периодов — нет повторов).
  const slowModA = createOscillator(sr, 0.07);
  const slowModB = createOscillator(sr, 0.31);
  const slowModC = createOscillator(sr, 0.63);
  const slowModD = createOscillator(sr, 0.89);

  // Мягкий однополюсный фильтр для шума (убирает резкое шипение).
  let noiseLpf = 0;
  // Плавно блуждающий дрейф тембра и гармоник (non-repeating random walk).
  let driftA = 0;
  let driftB = 0;
  const driftCoeff = Math.exp(-1 / (sr * 3.5));

  const filterL = createStateVariableFilter(sr);
  const filterR = createStateVariableFilter(sr);
  const spatial = createSpatialDelay(sr);
  const limiter = createSafetyLimiter(sr);

  // Мягкие сглаживатели параметров (tau = 60..90 мс) — полностью убирают любые щелчки и резкость.
  const smoothEnergy = createParamSmoother(sr, 0.07, 0.45);
  const smoothWarmth = createParamSmoother(sr, 0.09, 0.5);
  const smoothTension = createParamSmoother(sr, 0.08, 0.2);
  const smoothDepth = createParamSmoother(sr, 0.09, 0.6);
  const smoothDensity = createParamSmoother(sr, 0.08, 0.5);
  const smoothMotion = createParamSmoother(sr, 0.09, 0.4);
  const smoothRhythm = createParamSmoother(sr, 0.09, 0.3);

  return {
    processBlock(
      outL: Float32Array,
      outR: Float32Array,
      numFrames: number,
      params: SemanticParameters,
      quality: AudioQualityProfile,
      masterGain = AUDIO_LIMITS.maxMasterGain,
    ): boolean {
      const safeFrames = Math.max(0, Math.min(numFrames, outL.length, outR.length));
      const clamp01 = (v: number, fallback: number): number =>
        Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback;
      const pEnergy = clamp01(params.energy, 0.45);
      const pValence = clamp01(params.valence, 0.55);
      const pTension = clamp01(params.tension, 0.2);
      const pWarmth = clamp01(params.warmth, 0.5);
      const pDepth = clamp01(params.depth, 0.6);
      const pDensity = clamp01(params.density, 0.5);
      const pOrganic = clamp01(params.organic, 0.65);
      const pMotion = clamp01(params.motion, 0.4);
      const pRhythm = clamp01(params.rhythm, 0.3);
      const pVariation = clamp01(params.variation, 0.45);

      const oscCount = Math.min(quality.maxOscillators, AUDIO_LIMITS.maxOscillators);
      const noiseLayers = Math.min(quality.maxNoiseLayers, AUDIO_LIMITS.maxNoiseLayers);
      // Тёплая тональность: мягкий сдвиг высоты в пределах чистой кварты (без резких скачков).
      const baseFreq = spec.baseFrequencyHz * (0.88 + pValence * 0.28);
      const ratios = spec.harmonicRatios;
      const nw = spec.noiseWeights;

      // Несоизмеримые сверхмедленные частоты (периоды ~13s, ~21s, ~34s, ~55s при среднем motion).
      const pace = 0.55 + pMotion * 0.55 + pRhythm * 0.25;
      const fA = 0.077 * pace;
      const fB = 0.047 * pace;
      const fC = 0.029 * pace;
      const fD = 0.018 * pace;

      for (let i = 0; i < safeFrames; i += 1) {
        const energy = smoothEnergy.next(pEnergy);
        const warmth = smoothWarmth.next(pWarmth);
        const tension = smoothTension.next(pTension);
        const depth = smoothDepth.next(pDepth);
        const density = smoothDensity.next(pDensity);
        const motion = smoothMotion.next(pMotion);
        const rhythm = smoothRhythm.next(pRhythm);

        // 4 несоизмеримые медленные волны + плавное блуждание (не повторяется!).
        const mA = 0.5 + 0.5 * slowModA.next(fA, 'sine');
        const mB = 0.5 + 0.5 * slowModB.next(fB, 'sine');
        const mC = 0.5 + 0.5 * slowModC.next(fC, 'sine');
        const mD = 0.5 + 0.5 * slowModD.next(fD, 'sine');

        driftA = driftA * driftCoeff + driftNoise.brown() * (1 - driftCoeff) * (0.4 + pVariation * 0.9);
        driftB = driftB * driftCoeff + driftNoise.pink() * (1 - driftCoeff) * (0.4 + pVariation * 0.9);

        let sumL = 0;
        let sumR = 0;
        const voiceScale = 0.22 / Math.sqrt(Math.max(1, oscCount));

        for (let v = 0; v < oscCount; v += 1) {
          const ratio = ratios[v] ?? (v + 1);
          // Едва заметный живой хорус (< 0.18%), без диссонанса и «хоррора».
          const gentleChorus = 1 + (v - (oscCount - 1) * 0.5) * (0.00055 + motion * 0.00045) + driftA * 0.0012;
          const freq = baseFreq * ratio * gentleChorus;
          // Только тёплые sine и мягкий triangle (никакой резкой пилы!).
          const wave = v <= 3 ? 'sine' : 'triangle';
          const sig = oscs[v].next(freq, wave, 0);

          // Каждый голос плавно всплывает и растворяется по своей несоизмеримой огибающей.
          const swell = v === 0
            ? (0.68 + 0.32 * mD)
            : v === 1
              ? (0.45 + 0.55 * mC)
              : v === 2
                ? (0.35 + 0.65 * mB)
                : v === 3
                  ? (0.25 + 0.75 * mA * (0.5 + 0.5 * mC))
                  : (0.18 + 0.82 * mB * mD);

          const harmonicWeight = v === 0 ? 1.0 : (v <= 2 ? 0.62 : 0.36);
          const amp = voiceScale * harmonicWeight * swell * (0.48 + 0.52 * energy) * (v === 0 ? 1.0 : (0.35 + 0.65 * density));

          // Медленно дрейфующая стерео-панорама.
          const panDrift = (v % 2 === 0 ? -1 : 1) * (0.14 + depth * 0.22) * (0.6 + 0.4 * Math.sin(mA * Math.PI + v));
          const pan = 0.5 + panDrift;
          sumL += sig * amp * (1 - pan);
          sumR += sig * amp * pan;
        }

        // Тихая тёплая воздушная текстура (как далёкий ветер), пропущенная через мягкий LPF.
        let rawTex = 0;
        if (noiseLayers >= 1) rawTex += noise.brown() * nw[2] * (0.5 + 0.5 * depth);
        if (noiseLayers >= 2) rawTex += noise.pink() * nw[1] * (0.4 + 0.6 * pOrganic);
        if (noiseLayers >= 3) rawTex += noise.white() * nw[0] * (0.2 + 0.5 * tension);
        noiseLpf = noiseLpf * 0.92 + rawTex * 0.08;
        const tex = noiseLpf * (0.45 + 0.55 * mC);

        const dryL = sumL + tex;
        const dryR = sumR + tex * 0.94;

        // Бархатный тёплый SVF-фильтр (320..1550 Гц, мягкий Q <= 1.35 — никакого свиста!).
        const open = 0.5 * mA + 0.5 * mD + driftB * 0.25;
        const cutoffHz = 340 + (0.65 + (1 - warmth * 0.25) * 0.35) * (280 + energy * 720 + Math.max(0, open) * 420);
        const q = 0.68 + tension * 0.45 + rhythm * 0.15;
        const fL = filterL.process(dryL, cutoffHz, q, 'lowpass');
        const fR = filterR.process(dryR, cutoffHz * 1.02, q, 'lowpass');

        if (quality.enableSpatial) {
          const wet = 0.32 + depth * 0.42;
          const fb = 0.32 + depth * 0.34; // <= 0.66 < AUDIO_LIMITS.maxFeedbackGain (0.72)
          const damping = 0.62 + warmth * 0.26; // тёплое мягкое затухание хвоста
          spatial.processStereo(fL, fR, wet, fb, damping);
          outL[i] = spatial.outL;
          outR[i] = spatial.outR;
        } else {
          outL[i] = fL;
          outR[i] = fR;
        }
      }

      return limiter.processBlock(outL, outR, safeFrames, masterGain);
    },

    triggerFailSafeMute(): void {
      limiter.triggerFailSafeMute();
    },

    recoverFromFailSafe(): void {
      limiter.recoverFromFailSafe();
    },

    limiterStats(): SafetyLimiterStats {
      return limiter.stats();
    },

    reset(nextSeed: number): void {
      noise.reset(nextSeed);
      driftNoise.reset(nextSeed ^ 0x51a7f3);
      for (let i = 0; i < oscs.length; i += 1) {
        oscs[i].reset(((nextSeed + i * 137) % 1000) / 1000);
      }
      slowModA.reset(0.07);
      slowModB.reset(0.31);
      slowModC.reset(0.63);
      slowModD.reset(0.89);
      noiseLpf = 0;
      driftA = 0;
      driftB = 0;
      filterL.reset();
      filterR.reset();
      spatial.reset();
      limiter.reset();
      smoothEnergy.reset(0.45);
      smoothWarmth.reset(0.5);
      smoothTension.reset(0.2);
      smoothDepth.reset(0.6);
      smoothDensity.reset(0.5);
      smoothMotion.reset(0.4);
      smoothRhythm.reset(0.3);
    },
  };
}

/**
 * Доверенный автономный код AudioWorkletProcessor для регистрации в браузерном AudioWorklet.
 * Тёплый медитативный нециклический add9-пэд без аллокаций в process(), с DC-blocker и fail-safe лимитером (-1 dBFS).
 */
export const AUDIO_WORKLET_PROCESSOR_NAME = 'sense-foundation-audio-processor';

export const AUDIO_WORKLET_PROCESSOR_SOURCE = `
class SenseFoundationAudioProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.seed = typeof opts.seed === 'number' ? opts.seed : 42;
    this.rng = (this.seed >>> 0) || 0x9e3779b9;
    this.p0 = 0.0; this.p1 = 0.21; this.p2 = 0.43; this.p3 = 0.67;
    this.mA = 0.07; this.mB = 0.31; this.mC = 0.63;
    this.brown = 0;
    this.noiseLpf = 0;
    this.lpL = 0; this.lpR = 0;
    this.prevInL = 0; this.prevOutL = 0;
    this.prevInR = 0; this.prevOutR = 0;
    this.env = 0;
    this.master = 0;
    this.targetMaster = typeof opts.initialGain === 'number' && Number.isFinite(opts.initialGain)
      ? Math.max(0, Math.min(0.85, opts.initialGain))
      : 0;
    this.failSafe = false;
    this.params = {
      energy: 0.45, valence: 0.55, tension: 0.2, warmth: 0.5,
      depth: 0.6, density: 0.5, organic: 0.65, motion: 0.4,
      complexity: 0.5, rhythm: 0.3, variation: 0.45
    };
    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'params' && msg.params) {
        const p = msg.params;
        for (const k in this.params) {
          if (typeof p[k] === 'number' && Number.isFinite(p[k])) {
            this.params[k] = Math.max(0, Math.min(1, p[k]));
          }
        }
      } else if (msg.type === 'gain' && typeof msg.value === 'number' && Number.isFinite(msg.value)) {
        this.targetMaster = Math.max(0, Math.min(0.85, msg.value));
      } else if (msg.type === 'silence') {
        this.targetMaster = 0;
      } else if (msg.type === 'seed' && typeof msg.value === 'number') {
        this.rng = (msg.value >>> 0) || 0x9e3779b9;
      }
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out[1] || out[0];
    const n = outL.length;
    const sr = sampleRate;
    const invSr = 1 / sr;
    const p = this.params;
    const baseFreq = 130.81 * (0.88 + p.valence * 0.28);
    const pace = 0.55 + p.motion * 0.55;
    const dcR = 1 - (2 * Math.PI * 20) * invSr;
    const ramp = Math.exp(-1 / (sr * 0.05));
    const lpAlpha = Math.min(0.28, (2 * Math.PI * (420 + p.energy * 850)) * invSr);
    const ceiling = 0.891;

    for (let i = 0; i < n; i += 1) {
      this.master = this.master * ramp + this.targetMaster * (1 - ramp);
      this.rng ^= this.rng << 13;
      this.rng ^= this.rng >>> 17;
      this.rng ^= this.rng << 5;
      const white = ((this.rng >>> 0) / 2147483648) - 1;
      this.brown = Math.max(-1, Math.min(1, this.brown * 0.985 + white * 0.095));
      this.noiseLpf = this.noiseLpf * 0.92 + this.brown * 0.08;

      const wA = 0.5 + 0.5 * Math.sin(this.mA * 6.28318530718);
      const wB = 0.5 + 0.5 * Math.sin(this.mB * 6.28318530718);
      const wC = 0.5 + 0.5 * Math.sin(this.mC * 6.28318530718);

      const s0 = Math.sin(this.p0 * 6.28318530718) * (0.7 + 0.3 * wC);
      const s1 = Math.sin(this.p1 * 6.28318530718) * (0.4 + 0.6 * wB) * 0.62;
      const s2 = Math.sin(this.p2 * 6.28318530718) * (0.3 + 0.7 * wA) * 0.45;
      const s3 = Math.sin(this.p3 * 6.28318530718) * (0.2 + 0.8 * wA * wC) * 0.32;

      const amp = 0.14 * (0.48 + 0.52 * p.energy);
      const rawL = (s0 * 0.55 + s1 * 0.45 + s2 * 0.60 + s3 * 0.35) * amp + this.noiseLpf * 0.045 * (0.5 + 0.5 * wB);
      const rawR = (s0 * 0.45 + s1 * 0.55 + s2 * 0.40 + s3 * 0.65) * amp + this.noiseLpf * 0.042 * (0.5 + 0.5 * wC);

      this.lpL += (rawL - this.lpL) * lpAlpha;
      this.lpR += (rawR - this.lpR) * lpAlpha;
      let l = this.lpL;
      let r = this.lpR;

      if (!Number.isFinite(l) || !Number.isFinite(r) || Math.abs(l) > 16 || Math.abs(r) > 16) {
        this.failSafe = true;
        l = 0; r = 0;
      }
      if (this.failSafe) { l = 0; r = 0; }

      const dcL = l - this.prevInL + dcR * this.prevOutL; this.prevInL = l; this.prevOutL = dcL;
      const dcRVal = r - this.prevInR + dcR * this.prevOutR; this.prevInR = r; this.prevOutR = dcRVal;
      let oL = dcL * this.master;
      let oR = dcRVal * this.master;

      const pk = Math.max(Math.abs(oL), Math.abs(oR));
      this.env = pk > this.env ? pk : this.env * 0.9995 + pk * 0.0005;
      if (this.env > ceiling) { const k = ceiling / this.env; oL *= k; oR *= k; }
      outL[i] = Math.max(-ceiling, Math.min(ceiling, oL));
      outR[i] = Math.max(-ceiling, Math.min(ceiling, oR));

      this.p0 += baseFreq * invSr; if (this.p0 >= 1) this.p0 -= 1;
      this.p1 += (baseFreq * 1.5004) * invSr; if (this.p1 >= 1) this.p1 -= 1;
      this.p2 += (baseFreq * 2.0007) * invSr; if (this.p2 >= 1) this.p2 -= 1;
      this.p3 += (baseFreq * 2.2505) * invSr; if (this.p3 >= 1) this.p3 -= 1;
      this.mA += (0.077 * pace) * invSr; if (this.mA >= 1) this.mA -= 1;
      this.mB += (0.047 * pace) * invSr; if (this.mB >= 1) this.mB -= 1;
      this.mC += (0.029 * pace) * invSr; if (this.mC >= 1) this.mC -= 1;
    }
    return true;
  }
}
registerProcessor('${AUDIO_WORKLET_PROCESSOR_NAME}', SenseFoundationAudioProcessor);
`;
