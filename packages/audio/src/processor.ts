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
 */
export const TRUSTED_AUDIO_PROGRAMS: Readonly<Record<string, TrustedAudioProgramSpec>> = Object.freeze({
  [FOUNDATION_AUDIO_PROGRAM_ID]: Object.freeze({
    id: FOUNDATION_AUDIO_PROGRAM_ID,
    baseFrequencyHz: 110,
    harmonicRatios: Object.freeze([1.0, 1.5, 2.0, 2.5, 3.0, 4.0]),
    noiseWeights: Object.freeze([0.04, 0.14, 0.18] as const),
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
 * Процедурный синтезатор фундамента звуковой подсистемы (тестовый профиль sense.audio.foundation.v1):
 * осцилляторы (sine/triangle/saw) + FM/LFO модуляция + белый/розовый/коричневый шум + SVF-фильтр +
 * стерео-пространство + SafetyLimiter.
 */
export function createSenseAudioProcessor(
  programId: string,
  sampleRate: number,
  seed: number,
): SenseAudioProcessor {
  const spec = TRUSTED_AUDIO_PROGRAMS[programId] ?? TRUSTED_AUDIO_PROGRAMS[FOUNDATION_AUDIO_PROGRAM_ID];
  const sr = Math.max(AUDIO_LIMITS.minSampleRate, Math.min(sampleRate, AUDIO_LIMITS.maxSampleRate));

  const noise = createNoiseBank(seed);
  const oscs = Array.from({ length: AUDIO_LIMITS.maxOscillators }, (_, idx) =>
    createOscillator(sr, ((seed + idx * 97) % 1000) / 1000),
  );
  const lfo = createOscillator(sr, 0.125);
  const fmOsc = createOscillator(sr, 0.375);

  const filterL = createStateVariableFilter(sr);
  const filterR = createStateVariableFilter(sr);
  const spatial = createSpatialDelay(sr);
  const limiter = createSafetyLimiter(sr);

  // Сглаживатели ключевых DSP-параметров (tau >= 25 мс) для плавных безщелчковых переходов.
  const smoothEnergy = createParamSmoother(sr, 0.03, 0.5);
  const smoothWarmth = createParamSmoother(sr, 0.04, 0.5);
  const smoothTension = createParamSmoother(sr, 0.03, 0.25);
  const smoothDepth = createParamSmoother(sr, 0.04, 0.5);
  const smoothDensity = createParamSmoother(sr, 0.04, 0.5);
  const smoothMotion = createParamSmoother(sr, 0.04, 0.4);
  const smoothRhythm = createParamSmoother(sr, 0.05, 0.3);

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
      const pEnergy = clamp01(params.energy, 0.5);
      const pValence = clamp01(params.valence, 0.5);
      const pTension = clamp01(params.tension, 0.25);
      const pWarmth = clamp01(params.warmth, 0.5);
      const pDepth = clamp01(params.depth, 0.5);
      const pDensity = clamp01(params.density, 0.5);
      const pOrganic = clamp01(params.organic, 0.5);
      const pMotion = clamp01(params.motion, 0.4);
      const pRhythm = clamp01(params.rhythm, 0.3);

      const oscCount = Math.min(quality.maxOscillators, AUDIO_LIMITS.maxOscillators);
      const noiseLayers = Math.min(quality.maxNoiseLayers, AUDIO_LIMITS.maxNoiseLayers);
      const baseFreq = spec.baseFrequencyHz * (0.75 + pValence * 0.55);
      const ratios = spec.harmonicRatios;
      const nw = spec.noiseWeights;

      for (let i = 0; i < safeFrames; i += 1) {
        const energy = smoothEnergy.next(pEnergy);
        const warmth = smoothWarmth.next(pWarmth);
        const tension = smoothTension.next(pTension);
        const depth = smoothDepth.next(pDepth);
        const density = smoothDensity.next(pDensity);
        const motion = smoothMotion.next(pMotion);
        const rhythm = smoothRhythm.next(pRhythm);

        // Дыхательная LFO-модуляция и тонкая FM-текстура.
        const lfoRate = 0.12 + rhythm * 2.4 + motion * 0.8;
        const breathe = 0.5 + 0.5 * lfo.next(lfoRate, 'sine');
        const fmVal = fmOsc.next(baseFreq * (1.5 + tension * 0.5), 'sine') * (0.04 + tension * 0.18);

        let sumL = 0;
        let sumR = 0;
        const voiceScale = 0.24 / Math.sqrt(Math.max(1, oscCount));

        for (let v = 0; v < oscCount; v += 1) {
          const ratio = ratios[v] ?? (v + 1);
          const detune = 1 + (v - (oscCount - 1) * 0.5) * (0.002 + tension * 0.012);
          const freq = baseFreq * ratio * detune;
          const wave = v === 0 ? 'sine' : (v % 2 === 1 ? 'triangle' : 'saw');
          const sig = oscs[v].next(freq, wave, v > 0 ? fmVal : 0);
          const amp = voiceScale * (0.45 + 0.55 * energy) * (v === 0 ? 1.0 : (0.35 + 0.65 * density));
          // Мягкое стерео-разнесение голосов.
          const pan = 0.5 + (v % 2 === 0 ? -1 : 1) * (0.12 + depth * 0.22);
          sumL += sig * amp * (1 - pan);
          sumR += sig * amp * pan;
        }

        // Текстурные шумы: коричневый -> розовый -> белый (по бюджету качества).
        let tex = 0;
        if (noiseLayers >= 1) tex += noise.brown() * nw[2] * (0.4 + 0.6 * depth);
        if (noiseLayers >= 2) tex += noise.pink() * nw[1] * (0.3 + 0.7 * pOrganic);
        if (noiseLayers >= 3) tex += noise.white() * nw[0] * (0.15 + 0.85 * tension);
        tex *= 0.35 + 0.65 * breathe;

        const dryL = sumL + tex;
        const dryR = sumR + tex * 0.95;

        // SVF-фильтр, управляемый warmth, energy, breathe и tension.
        const cutoffHz = 240 + (1 - warmth * 0.35) * (600 + energy * 3400 + breathe * 900);
        const q = 0.7 + tension * 3.8;
        const fL = filterL.process(dryL, cutoffHz, q, 'lowpass');
        const fR = filterR.process(dryR, cutoffHz * 1.03, q, 'lowpass');

        if (quality.enableSpatial) {
          const wet = 0.14 + depth * 0.42;
          const fb = 0.18 + depth * 0.46; // <= 0.64 < AUDIO_LIMITS.maxFeedbackGain (0.72)
          const damping = 0.35 + warmth * 0.45;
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
      for (let i = 0; i < oscs.length; i += 1) {
        oscs[i].reset(((nextSeed + i * 97) % 1000) / 1000);
      }
      lfo.reset(0.125);
      fmOsc.reset(0.375);
      filterL.reset();
      filterR.reset();
      spatial.reset();
      limiter.reset();
      smoothEnergy.reset(0.5);
      smoothWarmth.reset(0.5);
      smoothTension.reset(0.25);
      smoothDepth.reset(0.5);
      smoothDensity.reset(0.5);
      smoothMotion.reset(0.4);
      smoothRhythm.reset(0.3);
    },
  };
}

/**
 * Доверенный автономный код AudioWorkletProcessor для регистрации в браузерном AudioWorklet.
 * Без аллокаций в process(), с DC-blocker и fail-safe лимитером (-1 dBFS).
 */
export const AUDIO_WORKLET_PROCESSOR_NAME = 'sense-foundation-audio-processor';

export const AUDIO_WORKLET_PROCESSOR_SOURCE = `
class SenseFoundationAudioProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.seed = typeof opts.seed === 'number' ? opts.seed : 42;
    this.rng = (this.seed >>> 0) || 0x9e3779b9;
    this.phase0 = 0;
    this.phase1 = 0.25;
    this.phase2 = 0.5;
    this.lfoPhase = 0;
    this.brown = 0;
    this.ic1L = 0; this.ic2L = 0;
    this.ic1R = 0; this.ic2R = 0;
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
      depth: 0.55, density: 0.45, organic: 0.65, motion: 0.4,
      complexity: 0.5, rhythm: 0.3, variation: 0.4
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
    const baseFreq = 110 * (0.75 + p.valence * 0.55);
    const lfoFreq = 0.12 + p.rhythm * 2.2 + p.motion * 0.8;
    const dcR = 1 - (2 * Math.PI * 20) * invSr;
    const ramp = Math.exp(-1 / (sr * 0.02));
    const ceiling = 0.891;

    for (let i = 0; i < n; i += 1) {
      this.master = this.master * ramp + this.targetMaster * (1 - ramp);
      this.rng ^= this.rng << 13;
      this.rng ^= this.rng >>> 17;
      this.rng ^= this.rng << 5;
      const white = ((this.rng >>> 0) / 2147483648) - 1;
      this.brown = Math.max(-1, Math.min(1, this.brown * 0.985 + white * 0.095));

      const breathe = 0.5 + 0.5 * Math.sin(this.lfoPhase * 6.28318530718);
      const s0 = Math.sin(this.phase0 * 6.28318530718);
      const s1 = Math.sin(this.phase1 * 6.28318530718);
      const s2 = Math.sin(this.phase2 * 6.28318530718);

      const amp = 0.16 * (0.4 + 0.6 * p.energy);
      let l = (s0 * 0.55 + s1 * 0.30 * (0.4 + 0.6 * p.density) + s2 * 0.15) * amp + this.brown * 0.12 * (0.4 + 0.6 * breathe);
      let r = (s0 * 0.50 + s1 * 0.35 * (0.4 + 0.6 * p.density) + s2 * 0.15) * amp + this.brown * 0.11 * (0.4 + 0.6 * breathe);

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

      this.phase0 += baseFreq * invSr; if (this.phase0 >= 1) this.phase0 -= 1;
      this.phase1 += (baseFreq * 1.501) * invSr; if (this.phase1 >= 1) this.phase1 -= 1;
      this.phase2 += (baseFreq * 2.002) * invSr; if (this.phase2 >= 1) this.phase2 -= 1;
      this.lfoPhase += lfoFreq * invSr; if (this.lfoPhase >= 1) this.lfoPhase -= 1;
    }
    return true;
  }
}
registerProcessor('${AUDIO_WORKLET_PROCESSOR_NAME}', SenseFoundationAudioProcessor);
`;
