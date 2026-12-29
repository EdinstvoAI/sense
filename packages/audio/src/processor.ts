import {
  createNoiseBank,
  createOscillator,
  createParamSmoother,
  createSeededNoiseRng,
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
 * Чистая светлая пентатоника D major / B minor (Hz):
 * D3, A3, D4, E4, F#4, A4, B4, D5, E5, F#5, A5 — любые сочетания абсолютно консонантны.
 */
const PENTATONIC_HZ = Object.freeze([
  146.83, // D3
  220.00, // A3
  293.66, // D4
  329.63, // E4
  369.99, // F#4
  440.00, // A4
  493.88, // B4
  587.33, // D5
  659.25, // E5
  739.99, // F#5
  880.00, // A5
] as const);

/**
 * Замкнутый реестр доверенных аудио-программ. Произвольный DSP-код извне запрещён.
 */
export const TRUSTED_AUDIO_PROGRAMS: Readonly<Record<string, TrustedAudioProgramSpec>> = Object.freeze({
  [FOUNDATION_AUDIO_PROGRAM_ID]: Object.freeze({
    id: FOUNDATION_AUDIO_PROGRAM_ID,
    baseFrequencyHz: 146.83, // D3
    harmonicRatios: Object.freeze([1.0, 1.5, 2.0, 2.5, 3.0, 4.0]),
    noiseWeights: Object.freeze([0.004, 0.018, 0.032] as const),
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

const PLUCK_VOICES = 4;

/**
 * Музыкальный процедурный ambient-синтезатор (sense.audio.foundation.v1):
 * - Никакого непрерывного глиссандо-сирены: все высоты строго в чистой пентатонике;
 * - Слой 1: тихая тёплая облачная подложка (3 мягких синус-голоса с медленным дыханием);
 * - Слой 2: 4 полифонических войлочных/хрустальных голоса (felt piano / kalimba),
 *   органически рождающих нежные ноты с мягкой атакой и естественным затуханием обертонов;
 * - Слой 3: тихий тёплый отфильтрованный воздух + широкий стерео-реверб + SafetyLimiter.
 */
export function createSenseAudioProcessor(
  programId: string,
  sampleRate: number,
  seed: number,
): SenseAudioProcessor {
  const spec = TRUSTED_AUDIO_PROGRAMS[programId] ?? TRUSTED_AUDIO_PROGRAMS[FOUNDATION_AUDIO_PROGRAM_ID];
  const sr = Math.max(AUDIO_LIMITS.minSampleRate, Math.min(sampleRate, AUDIO_LIMITS.maxSampleRate));
  const invSr = 1 / sr;

  const noise = createNoiseBank(seed);
  const noteRng = createSeededNoiseRng(seed ^ 0x4a7b2c);

  // Слой 1: тихая тёплая облачная подложка (D3, A3, F#4 — фиксированный светлый аккорд без глиссандо).
  const padOsc0 = createOscillator(sr, 0.0);
  const padOsc1 = createOscillator(sr, 0.33);
  const padOsc2 = createOscillator(sr, 0.67);
  const padBreatheA = createOscillator(sr, 0.11);
  const padBreatheB = createOscillator(sr, 0.47);

  // Слой 2: 4 полифонических нотных голоса (felt piano / kalimba) — предвыделенные типизированные массивы (zero-alloc).
  const vPhase1 = new Float64Array(PLUCK_VOICES);
  const vPhase2 = new Float64Array(PLUCK_VOICES);
  const vFreq = new Float64Array(PLUCK_VOICES);
  const vEnv = new Float64Array(PLUCK_VOICES);
  const vAttack = new Float64Array(PLUCK_VOICES);
  const vDecay = new Float64Array(PLUCK_VOICES);
  const vOvertoneEnv = new Float64Array(PLUCK_VOICES);
  const vPan = new Float64Array(PLUCK_VOICES);
  const vVel = new Float64Array(PLUCK_VOICES);
  const vStage = new Int8Array(PLUCK_VOICES); // 0 = idle, 1 = attack, 2 = decay

  let nextVoice = 0;
  let samplesUntilNote = Math.round(sr * 0.18); // первая мягкая нота почти сразу
  let lastNoteIdx = 4;

  let noiseLpf = 0;
  const filterL = createStateVariableFilter(sr);
  const filterR = createStateVariableFilter(sr);
  const spatial = createSpatialDelay(sr);
  const limiter = createSafetyLimiter(sr);

  const smoothEnergy = createParamSmoother(sr, 0.08, 0.5);
  const smoothWarmth = createParamSmoother(sr, 0.09, 0.5);
  const smoothDepth = createParamSmoother(sr, 0.09, 0.6);
  const smoothDensity = createParamSmoother(sr, 0.08, 0.5);

  function triggerNote(valence: number, energy: number, warmth: number, tension: number, variation: number): void {
    const v = nextVoice;
    nextVoice = (nextVoice + 1) % PLUCK_VOICES;

    // Выбор мелодической ноты из пентатоники с плавным шагом (без хаотичных скачков).
    const minIdx = valence > 0.55 ? 2 : 1;
    const maxIdx = valence > 0.65 ? 10 : (valence > 0.35 ? 8 : 6);
    const step = Math.round((noteRng.nextUnit() - 0.48) * (2.5 + variation * 4.5));
    let idx = lastNoteIdx + (step === 0 ? (noteRng.nextUnit() > 0.5 ? 1 : -1) : step);
    if (idx < minIdx) idx = minIdx + Math.floor(noteRng.nextUnit() * 2);
    if (idx > maxIdx) idx = maxIdx - Math.floor(noteRng.nextUnit() * 2);
    // При лёгком tension иногда берём воздушную 9-ю ступень (E4 / E5).
    if (tension > 0.55 && noteRng.nextUnit() < 0.25) idx = valence > 0.5 ? 8 : 3;
    lastNoteIdx = idx;

    vFreq[v] = PENTATONIC_HZ[idx] ?? 293.66;
    vPhase1[v] = 0;
    vPhase2[v] = 0;
    vEnv[v] = 0;
    vOvertoneEnv[v] = 1;
    vStage[v] = 1;
    // Мягкая войлочная атака (35..70 мс) и длинное тёплое затухание (2.2..3.8 с).
    const attackSec = 0.035 + warmth * 0.035;
    const decaySec = 2.2 + (1 - energy * 0.35) * 1.4;
    vAttack[v] = 1 / Math.max(1, sr * attackSec);
    vDecay[v] = Math.exp(-1 / (sr * decaySec));
    vPan[v] = 0.28 + noteRng.nextUnit() * 0.44;
    vVel[v] = (0.16 + energy * 0.14) * (0.78 + noteRng.nextUnit() * 0.32);
  }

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
      const pValence = clamp01(params.valence, 0.55);
      const pTension = clamp01(params.tension, 0.2);
      const pWarmth = clamp01(params.warmth, 0.5);
      const pDepth = clamp01(params.depth, 0.6);
      const pDensity = clamp01(params.density, 0.5);
      const pOrganic = clamp01(params.organic, 0.65);
      const pMotion = clamp01(params.motion, 0.4);
      const pRhythm = clamp01(params.rhythm, 0.35);
      const pVariation = clamp01(params.variation, 0.45);

      const activePlucks = quality.tier === 'low' ? 2 : PLUCK_VOICES;
      const noiseLayers = Math.min(quality.maxNoiseLayers, AUDIO_LIMITS.maxNoiseLayers);
      const nw = spec.noiseWeights;

      for (let i = 0; i < safeFrames; i += 1) {
        const energy = smoothEnergy.next(pEnergy);
        const warmth = smoothWarmth.next(pWarmth);
        const depth = smoothDepth.next(pDepth);
        const density = smoothDensity.next(pDensity);

        // Органическое расписание нот (нерегулярные интервалы 0.65..2.1 с — никакого метронома!).
        samplesUntilNote -= 1;
        if (samplesUntilNote <= 0) {
          triggerNote(pValence, energy, warmth, pTension, pVariation);
          const avgSec = Math.max(0.55, 1.85 - (pMotion * 0.55 + pRhythm * 0.45 + density * 0.35));
          const jitter = 0.62 + noteRng.nextUnit() * 0.85;
          samplesUntilNote = Math.max(Math.round(sr * 0.35), Math.round(sr * avgSec * jitter));
        }

        // Слой 1: очень мягкая тёплая облачная подложка (D3 + A3 + F#4), едва слышное дыхание.
        const brA = 0.5 + 0.5 * padBreatheA.next(0.061, 'sine');
        const brB = 0.5 + 0.5 * padBreatheB.next(0.037, 'sine');
        const padAmp = 0.045 * (0.45 + 0.55 * energy) * (0.55 + 0.45 * depth);
        const pad0 = padOsc0.next(146.83, 'sine') * (0.65 + 0.35 * brA);
        const pad1 = padOsc1.next(220.00, 'sine') * (0.45 + 0.55 * brB) * 0.65;
        const pad2 = padOsc2.next(369.99, 'sine') * (0.30 + 0.70 * brA * brB) * (0.28 + 0.25 * pValence);

        let sumL = (pad0 * 0.52 + pad1 * 0.46 + pad2 * 0.58) * padAmp;
        let sumR = (pad0 * 0.48 + pad1 * 0.54 + pad2 * 0.42) * padAmp;

        // Слой 2: полифонические мягкие нотные капли (основной тон + быстро затухающая 2-я гармоника).
        for (let v = 0; v < activePlucks; v += 1) {
          const st = vStage[v];
          if (st === 0) continue;

          if (st === 1) {
            vEnv[v] += vAttack[v];
            if (vEnv[v] >= 1) {
              vEnv[v] = 1;
              vStage[v] = 2;
            }
          } else {
            vEnv[v] *= vDecay[v];
            if (vEnv[v] < 0.0004) {
              vEnv[v] = 0;
              vStage[v] = 0;
              continue;
            }
          }
          // Обертон затухает в 4 раза быстрее — создаёт живой «войлочный/стеклянный» тембр.
          vOvertoneEnv[v] *= 0.99982;

          const f = vFreq[v];
          const p1 = vPhase1[v];
          const p2 = vPhase2[v];
          const fundamental = Math.sin(p1 * Math.PI * 2);
          const overtone = Math.sin(p2 * Math.PI * 2) * (0.24 * (1 - warmth * 0.45)) * vOvertoneEnv[v];
          const tone = (fundamental + overtone) * vEnv[v] * vVel[v];

          const pan = vPan[v];
          sumL += tone * (1 - pan);
          sumR += tone * pan;

          vPhase1[v] = p1 + f * invSr;
          if (vPhase1[v] >= 1) vPhase1[v] -= 1;
          vPhase2[v] = p2 + (f * 2.0) * invSr;
          if (vPhase2[v] >= 1) vPhase2[v] -= 1;
        }

        // Слой 3: деликатный тёплый воздух (едва слышная атмосфера).
        let rawTex = 0;
        if (noiseLayers >= 1) rawTex += noise.brown() * nw[2] * (0.5 + 0.5 * depth);
        if (noiseLayers >= 2) rawTex += noise.pink() * nw[1] * (0.4 + 0.6 * pOrganic);
        if (noiseLayers >= 3) rawTex += noise.white() * nw[0] * 0.35;
        noiseLpf = noiseLpf * 0.94 + rawTex * 0.06;
        const air = noiseLpf * (0.4 + 0.6 * brB);

        const dryL = sumL + air;
        const dryR = sumR + air * 0.95;

        // Тёплый открытый фильтр (1200..3400 Гц, Q = 0.72 — чистый, светлый, без свиста).
        const cutoffHz = 1200 + (1 - warmth * 0.45) * (900 + energy * 1300);
        const fL = filterL.process(dryL, cutoffHz, 0.72, 'lowpass');
        const fR = filterR.process(dryR, cutoffHz * 1.01, 0.72, 'lowpass');

        if (quality.enableSpatial) {
          const wet = 0.42 + depth * 0.34;
          const fb = 0.44 + depth * 0.22; // <= 0.66 < AUDIO_LIMITS.maxFeedbackGain (0.72)
          const damping = 0.58 + warmth * 0.28;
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
      noteRng.reset(nextSeed ^ 0x4a7b2c);
      padOsc0.reset(0.0);
      padOsc1.reset(0.33);
      padOsc2.reset(0.67);
      padBreatheA.reset(0.11);
      padBreatheB.reset(0.47);
      vPhase1.fill(0);
      vPhase2.fill(0);
      vFreq.fill(293.66);
      vEnv.fill(0);
      vOvertoneEnv.fill(0);
      vStage.fill(0);
      nextVoice = 0;
      samplesUntilNote = Math.round(sr * 0.18);
      lastNoteIdx = 4;
      noiseLpf = 0;
      filterL.reset();
      filterR.reset();
      spatial.reset();
      limiter.reset();
      smoothEnergy.reset(0.5);
      smoothWarmth.reset(0.5);
      smoothDepth.reset(0.6);
      smoothDensity.reset(0.5);
    },
  };
}

/**
 * Доверенный автономный код AudioWorkletProcessor для регистрации в браузерном AudioWorklet.
 * Музыкальный пентатонический ambient-пэд + войлочные нотные капли без аллокаций в process(),
 * с DC-blocker и fail-safe лимитером (-1 dBFS).
 */
export const AUDIO_WORKLET_PROCESSOR_NAME = 'sense-foundation-audio-processor';

export const AUDIO_WORKLET_PROCESSOR_SOURCE = `
class SenseFoundationAudioProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.seed = typeof opts.seed === 'number' ? opts.seed : 42;
    this.rng = (this.seed >>> 0) || 0x9e3779b9;
    this.scale = [146.83, 220.0, 293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.25, 739.99];
    this.pad0 = 0; this.pad1 = 0.33; this.pad2 = 0.67;
    this.brA = 0.11; this.brB = 0.47;
    this.vP1 = new Float64Array(4);
    this.vP2 = new Float64Array(4);
    this.vF = new Float64Array(4);
    this.vE = new Float64Array(4);
    this.vO = new Float64Array(4);
    this.vA = new Float64Array(4);
    this.vD = new Float64Array(4);
    this.vPan = new Float64Array(4);
    this.vVel = new Float64Array(4);
    this.vSt = new Int8Array(4);
    this.nextV = 0;
    this.lastIdx = 4;
    this.untilNote = 8000;
    this.prevInL = 0; this.prevOutL = 0;
    this.prevInR = 0; this.prevOutR = 0;
    this.env = 0;
    this.master = 0;
    this.targetMaster = typeof opts.initialGain === 'number' && Number.isFinite(opts.initialGain)
      ? Math.max(0, Math.min(0.85, opts.initialGain))
      : 0;
    this.failSafe = false;
    this.params = {
      energy: 0.5, valence: 0.55, tension: 0.2, warmth: 0.5,
      depth: 0.6, density: 0.5, organic: 0.65, motion: 0.4,
      complexity: 0.5, rhythm: 0.35, variation: 0.45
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
  nextRand() {
    this.rng ^= this.rng << 13;
    this.rng ^= this.rng >>> 17;
    this.rng ^= this.rng << 5;
    return (this.rng >>> 0) / 4294967296;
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
    const dcR = 1 - (2 * Math.PI * 20) * invSr;
    const ramp = Math.exp(-1 / (sr * 0.05));
    const ceiling = 0.891;

    for (let i = 0; i < n; i += 1) {
      this.master = this.master * ramp + this.targetMaster * (1 - ramp);
      this.untilNote -= 1;
      if (this.untilNote <= 0) {
        const v = this.nextV;
        this.nextV = (this.nextV + 1) & 3;
        const step = Math.round((this.nextRand() - 0.48) * 4);
        let idx = Math.max(1, Math.min(this.scale.length - 1, this.lastIdx + (step || 1)));
        this.lastIdx = idx;
        this.vF[v] = this.scale[idx];
        this.vP1[v] = 0; this.vP2[v] = 0;
        this.vE[v] = 0; this.vO[v] = 1; this.vSt[v] = 1;
        this.vA[v] = 1 / Math.max(1, sr * (0.04 + p.warmth * 0.03));
        this.vD[v] = Math.exp(-1 / (sr * 2.5));
        this.vPan[v] = 0.3 + this.nextRand() * 0.4;
        this.vVel[v] = 0.16 + p.energy * 0.12;
        this.untilNote = Math.round(sr * (0.7 + this.nextRand() * 1.2));
      }

      const bA = 0.5 + 0.5 * Math.sin(this.brA * 6.28318530718);
      const bB = 0.5 + 0.5 * Math.sin(this.brB * 6.28318530718);
      const pAmp = 0.045 * (0.5 + 0.5 * p.energy);
      let l = (Math.sin(this.pad0 * 6.28318530718) * 0.55 + Math.sin(this.pad1 * 6.28318530718) * 0.35 * bB) * pAmp;
      let r = (Math.sin(this.pad0 * 6.28318530718) * 0.45 + Math.sin(this.pad2 * 6.28318530718) * 0.35 * bA) * pAmp;

      for (let v = 0; v < 4; v += 1) {
        const st = this.vSt[v];
        if (st === 0) continue;
        if (st === 1) {
          this.vE[v] += this.vA[v];
          if (this.vE[v] >= 1) { this.vE[v] = 1; this.vSt[v] = 2; }
        } else {
          this.vE[v] *= this.vD[v];
          if (this.vE[v] < 0.0004) { this.vE[v] = 0; this.vSt[v] = 0; continue; }
        }
        this.vO[v] *= 0.99982;
        const tone = (Math.sin(this.vP1[v] * 6.28318530718) + Math.sin(this.vP2[v] * 6.28318530718) * 0.2 * this.vO[v]) * this.vE[v] * this.vVel[v];
        l += tone * (1 - this.vPan[v]);
        r += tone * this.vPan[v];
        this.vP1[v] += this.vF[v] * invSr; if (this.vP1[v] >= 1) this.vP1[v] -= 1;
        this.vP2[v] += this.vF[v] * 2 * invSr; if (this.vP2[v] >= 1) this.vP2[v] -= 1;
      }

      if (!Number.isFinite(l) || !Number.isFinite(r) || Math.abs(l) > 16 || Math.abs(r) > 16) {
        this.failSafe = true; l = 0; r = 0;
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

      this.pad0 += 146.83 * invSr; if (this.pad0 >= 1) this.pad0 -= 1;
      this.pad1 += 220.0 * invSr; if (this.pad1 >= 1) this.pad1 -= 1;
      this.pad2 += 369.99 * invSr; if (this.pad2 >= 1) this.pad2 -= 1;
      this.brA += 0.061 * invSr; if (this.brA >= 1) this.brA -= 1;
      this.brB += 0.037 * invSr; if (this.brB >= 1) this.brB -= 1;
    }
    return true;
  }
}
registerProcessor('${AUDIO_WORKLET_PROCESSOR_NAME}', SenseFoundationAudioProcessor);
`;
