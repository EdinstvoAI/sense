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
import { AUDIO_INSTRUMENT_IDS, AUDIO_LIMITS } from './types.js';
import type { AudioInstrumentId, AudioQualityProfile, SemanticParameters } from './types.js';

export const FOUNDATION_AUDIO_PROGRAM_ID = 'sense.audio.foundation.v1';

export interface AudioInstrumentProfile {
  readonly id: AudioInstrumentId;
  readonly overtoneRatio: number;
  readonly overtoneGain: number;
  readonly overtoneDecay: number;
  readonly attackMinSec: number;
  readonly attackMaxSec: number;
  readonly decayMinSec: number;
  readonly decayMaxSec: number;
  readonly padGain: number;
  readonly noteGain: number;
  readonly airGain: number;
  readonly noteIntervalScale: number;
  readonly minScaleIdx: number;
  readonly maxScaleIdx: number;
  readonly cutoffBaseHz: number;
  readonly shimmerHz: number;
}

export const AUDIO_INSTRUMENT_PROFILES: Readonly<Record<AudioInstrumentId, AudioInstrumentProfile>> = Object.freeze({
  'felt-piano': Object.freeze({
    id: 'felt-piano',
    overtoneRatio: 2.0,
    overtoneGain: 0.24,
    overtoneDecay: 0.99982,
    attackMinSec: 0.035,
    attackMaxSec: 0.070,
    decayMinSec: 2.2,
    decayMaxSec: 3.6,
    padGain: 0.045,
    noteGain: 1.0,
    airGain: 1.0,
    noteIntervalScale: 1.0,
    minScaleIdx: 1,
    maxScaleIdx: 9,
    cutoffBaseHz: 1200,
    shimmerHz: 0,
  }),
  'singing-bowl': Object.freeze({
    id: 'singing-bowl',
    overtoneRatio: 2.756,
    overtoneGain: 0.30,
    overtoneDecay: 0.99996,
    attackMinSec: 0.16,
    attackMaxSec: 0.34,
    decayMinSec: 4.2,
    decayMaxSec: 6.4,
    padGain: 0.062,
    noteGain: 0.95,
    airGain: 0.72,
    noteIntervalScale: 1.65,
    minScaleIdx: 0,
    maxScaleIdx: 6,
    cutoffBaseHz: 1050,
    shimmerHz: 1.6,
  }),
  'kalimba-water': Object.freeze({
    id: 'kalimba-water',
    overtoneRatio: 2.0,
    overtoneGain: 0.34,
    overtoneDecay: 0.99955,
    attackMinSec: 0.008,
    attackMaxSec: 0.018,
    decayMinSec: 1.2,
    decayMaxSec: 2.0,
    padGain: 0.024,
    noteGain: 1.05,
    airGain: 0.85,
    noteIntervalScale: 0.75,
    minScaleIdx: 3,
    maxScaleIdx: 10,
    cutoffBaseHz: 1800,
    shimmerHz: 0,
  }),
  'warm-strings': Object.freeze({
    id: 'warm-strings',
    overtoneRatio: 1.501,
    overtoneGain: 0.36,
    overtoneDecay: 0.99997,
    attackMinSec: 0.42,
    attackMaxSec: 0.78,
    decayMinSec: 3.4,
    decayMaxSec: 5.2,
    padGain: 0.075,
    noteGain: 0.88,
    airGain: 0.65,
    noteIntervalScale: 1.5,
    minScaleIdx: 0,
    maxScaleIdx: 7,
    cutoffBaseHz: 980,
    shimmerHz: 0.45,
  }),
  'rain-wind': Object.freeze({
    id: 'rain-wind',
    overtoneRatio: 2.0,
    overtoneGain: 0.16,
    overtoneDecay: 0.99940,
    attackMinSec: 0.012,
    attackMaxSec: 0.025,
    decayMinSec: 0.9,
    decayMaxSec: 1.5,
    padGain: 0.018,
    noteGain: 0.45,
    airGain: 4.8,
    noteIntervalScale: 1.9,
    minScaleIdx: 4,
    maxScaleIdx: 10,
    cutoffBaseHz: 1500,
    shimmerHz: 0,
  }),
});

export function isAudioInstrumentId(value: unknown): value is AudioInstrumentId {
  return typeof value === 'string' && (AUDIO_INSTRUMENT_IDS as readonly string[]).includes(value);
}

export interface TrustedAudioProgramSpec {
  readonly id: string;
  readonly defaultInstrument: AudioInstrumentId;
  readonly baseFrequencyHz: number;
  readonly harmonicRatios: readonly number[];
  readonly noiseWeights: readonly [number, number, number]; // white, pink, brown
}

/**
 * Чистая светлая пентатоника D major / B minor (Hz):
 * D3, A3, D4, E4, F#4, A4, B4, D5, E5, F#5, A5 — любые сочетания абсолютно консонантны.
 */
const PENTATONIC_HZ = Object.freeze([
  146.83, // 0: D3
  220.00, // 1: A3
  293.66, // 2: D4
  329.63, // 3: E4
  369.99, // 4: F#4
  440.00, // 5: A4
  493.88, // 6: B4
  587.33, // 7: D5
  659.25, // 8: E5
  739.99, // 9: F#5
  880.00, // 10: A5
] as const);

/**
 * 4-аккордовая модальная прогрессия Dmaj9 -> Bm7 -> Gmaj7 -> A6/9:
 * каждая ступень задаёт корневой слайд-бас и 3 голоса тёплого пэда.
 */
const CHORD_PROGRESSION = Object.freeze([
  Object.freeze({ bass: 73.42,  pad: Object.freeze([146.83, 220.00, 369.99]), tones: Object.freeze([2, 4, 5, 7, 8]) }), // Dmaj9
  Object.freeze({ bass: 123.47, pad: Object.freeze([123.47, 185.00, 293.66]), tones: Object.freeze([1, 2, 4, 6, 7]) }), // Bm7
  Object.freeze({ bass: 98.00,  pad: Object.freeze([146.83, 246.94, 369.99]), tones: Object.freeze([0, 2, 4, 6, 8]) }), // Gmaj7
  Object.freeze({ bass: 110.00, pad: Object.freeze([164.81, 220.00, 329.63]), tones: Object.freeze([1, 3, 5, 7, 8]) }), // A6/9
] as const);

/**
 * Замкнутый реестр доверенных аудио-программ. Произвольный DSP-код извне запрещён.
 */
export const TRUSTED_AUDIO_PROGRAMS: Readonly<Record<string, TrustedAudioProgramSpec>> = Object.freeze({
  [FOUNDATION_AUDIO_PROGRAM_ID]: Object.freeze({
    id: FOUNDATION_AUDIO_PROGRAM_ID,
    defaultInstrument: 'felt-piano',
    baseFrequencyHz: 146.83, // D3
    harmonicRatios: Object.freeze([1.0, 1.5, 2.0, 2.5, 3.0, 4.0]),
    noiseWeights: Object.freeze([0.004, 0.018, 0.032] as const),
  }),
  'sense.audio.instrument.felt-piano.v1': Object.freeze({
    id: 'sense.audio.instrument.felt-piano.v1',
    defaultInstrument: 'felt-piano',
    baseFrequencyHz: 146.83,
    harmonicRatios: Object.freeze([1.0, 1.5, 2.0, 2.5, 3.0, 4.0]),
    noiseWeights: Object.freeze([0.004, 0.018, 0.032] as const),
  }),
  'sense.audio.instrument.singing-bowl.v1': Object.freeze({
    id: 'sense.audio.instrument.singing-bowl.v1',
    defaultInstrument: 'singing-bowl',
    baseFrequencyHz: 146.83,
    harmonicRatios: Object.freeze([1.0, 1.5, 2.756, 4.0]),
    noiseWeights: Object.freeze([0.003, 0.014, 0.028] as const),
  }),
  'sense.audio.instrument.kalimba-water.v1': Object.freeze({
    id: 'sense.audio.instrument.kalimba-water.v1',
    defaultInstrument: 'kalimba-water',
    baseFrequencyHz: 293.66,
    harmonicRatios: Object.freeze([1.0, 2.0, 3.0]),
    noiseWeights: Object.freeze([0.005, 0.020, 0.022] as const),
  }),
  'sense.audio.instrument.warm-strings.v1': Object.freeze({
    id: 'sense.audio.instrument.warm-strings.v1',
    defaultInstrument: 'warm-strings',
    baseFrequencyHz: 146.83,
    harmonicRatios: Object.freeze([1.0, 1.501, 2.0, 3.0]),
    noiseWeights: Object.freeze([0.002, 0.012, 0.024] as const),
  }),
  'sense.audio.instrument.rain-wind.v1': Object.freeze({
    id: 'sense.audio.instrument.rain-wind.v1',
    defaultInstrument: 'rain-wind',
    baseFrequencyHz: 146.83,
    harmonicRatios: Object.freeze([1.0, 2.0]),
    noiseWeights: Object.freeze([0.018, 0.056, 0.072] as const),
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
  setInstrument(instrument: AudioInstrumentId): void;
  instrument(): AudioInstrumentId;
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
  initialInstrument?: AudioInstrumentId,
): SenseAudioProcessor {
  const spec = TRUSTED_AUDIO_PROGRAMS[programId] ?? TRUSTED_AUDIO_PROGRAMS[FOUNDATION_AUDIO_PROGRAM_ID];
  let currentInstrumentId: AudioInstrumentId = initialInstrument && isAudioInstrumentId(initialInstrument)
    ? initialInstrument
    : spec.defaultInstrument;
  let inst = AUDIO_INSTRUMENT_PROFILES[currentInstrumentId];
  const sr = Math.max(AUDIO_LIMITS.minSampleRate, Math.min(sampleRate, AUDIO_LIMITS.maxSampleRate));
  const invSr = 1 / sr;

  const noise = createNoiseBank(seed);
  const noteRng = createSeededNoiseRng(seed ^ 0x4a7b2c);

  // Слой 1: тёплый слайд-бас (portamento glide) + эволюционирующая аккордовая подложка (Dmaj9 -> Bm7 -> Gmaj7 -> A6/9).
  const bassOsc1 = createOscillator(sr, 0.0);
  const bassOsc2 = createOscillator(sr, 0.0);
  const padOsc0 = createOscillator(sr, 0.0);
  const padOsc1 = createOscillator(sr, 0.33);
  const padOsc2 = createOscillator(sr, 0.67);
  const padBreatheA = createOscillator(sr, 0.11);
  const padBreatheB = createOscillator(sr, 0.47);
  const shimmerOsc = createOscillator(sr, 0.25);

  let chordIdx = 0;
  let samplesUntilChord = Math.round(sr * 4.0);
  let bassFreq = CHORD_PROGRESSION[0].bass;
  let padFreq0 = CHORD_PROGRESSION[0].pad[0];
  let padFreq1 = CHORD_PROGRESSION[0].pad[1];
  let padFreq2 = CHORD_PROGRESSION[0].pad[2];
  let bassPulseEnv = 1.0;
  let phraseNotesLeft = 3;
  let pulseSamples = Math.round(sr * 0.5);
  let softPulseEnv = 0;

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

    // Выбор мелодической ноты с притяжением к текущему аккорду прогрессии (осмысленные фразы).
    const chord = CHORD_PROGRESSION[chordIdx];
    const minIdx = Math.max(inst.minScaleIdx, valence > 0.55 ? inst.minScaleIdx + 1 : inst.minScaleIdx);
    const maxIdx = Math.min(inst.maxScaleIdx, valence > 0.65 ? inst.maxScaleIdx : Math.max(minIdx + 2, inst.maxScaleIdx - 2));
    let idx: number;
    if (noteRng.nextUnit() < 0.65) {
      const pick = chord.tones[Math.floor(noteRng.nextUnit() * chord.tones.length)] ?? 4;
      idx = Math.max(minIdx, Math.min(maxIdx, pick + (valence > 0.65 && noteRng.nextUnit() < 0.35 ? 2 : 0)));
    } else {
      const step = Math.round((noteRng.nextUnit() - 0.48) * (2.5 + variation * 4.0));
      idx = lastNoteIdx + (step === 0 ? (noteRng.nextUnit() > 0.5 ? 1 : -1) : step);
      if (idx < minIdx) idx = minIdx + Math.floor(noteRng.nextUnit() * 2);
      if (idx > maxIdx) idx = maxIdx - Math.floor(noteRng.nextUnit() * 2);
    }
    if (tension > 0.55 && noteRng.nextUnit() < 0.22) {
      idx = Math.min(maxIdx, Math.max(minIdx, valence > 0.5 ? 8 : 3));
    }
    lastNoteIdx = idx;

    vFreq[v] = PENTATONIC_HZ[idx] ?? 293.66;
    vPhase1[v] = 0;
    vPhase2[v] = 0;
    vEnv[v] = 0;
    vOvertoneEnv[v] = 1;
    vStage[v] = 1;
    const attackSec = inst.attackMinSec + warmth * (inst.attackMaxSec - inst.attackMinSec);
    const decaySec = inst.decayMinSec + (1 - energy * 0.35) * (inst.decayMaxSec - inst.decayMinSec);
    vAttack[v] = 1 / Math.max(1, sr * attackSec);
    vDecay[v] = Math.exp(-1 / (sr * decaySec));
    vPan[v] = 0.28 + noteRng.nextUnit() * 0.44;
    vVel[v] = (0.16 + energy * 0.14) * inst.noteGain * (0.78 + noteRng.nextUnit() * 0.32);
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

      const bassGlide = 1 - Math.exp(-1 / (sr * 0.32)); // плавный 320мс музыкальный слайд баса!
      const padGlide = 1 - Math.exp(-1 / (sr * 0.65));  // шёлковый voice-leading аккордового пэда

      for (let i = 0; i < safeFrames; i += 1) {
        const energy = smoothEnergy.next(pEnergy);
        const warmth = smoothWarmth.next(pWarmth);
        const depth = smoothDepth.next(pDepth);
        const density = smoothDensity.next(pDensity);

        // Смена аккорда прогрессии каждые ~3.8..5.4 секунды.
        samplesUntilChord -= 1;
        if (samplesUntilChord <= 0) {
          chordIdx = (chordIdx + 1) % CHORD_PROGRESSION.length;
          bassPulseEnv = 1.0;
          const chordSec = 4.8 - pMotion * 1.1;
          samplesUntilChord = Math.round(sr * Math.max(3.2, chordSec));
        }

        // Фразовое расписание мелодии (3-4 ноты подряд, затем пауза-вдох).
        samplesUntilNote -= 1;
        if (samplesUntilNote <= 0) {
          triggerNote(pValence, energy, warmth, pTension, pVariation);
          phraseNotesLeft -= 1;
          if (phraseNotesLeft <= 0) {
            phraseNotesLeft = 2 + Math.floor(noteRng.nextUnit() * 3);
            const restSec = (1.15 + noteRng.nextUnit() * 0.75) * inst.noteIntervalScale;
            samplesUntilNote = Math.max(Math.round(sr * 0.55), Math.round(sr * restSec));
          } else {
            const stepSec = Math.max(0.28, (0.58 - pMotion * 0.16 - pRhythm * 0.14) * inst.noteIntervalScale);
            const jitter = 0.78 + noteRng.nextUnit() * 0.44;
            samplesUntilNote = Math.max(Math.round(sr * 0.24), Math.round(sr * stepSec * jitter));
          }
        }

        // Мягкий органический пульс-дыхание (управляется rhythm).
        pulseSamples -= 1;
        if (pulseSamples <= 0) {
          softPulseEnv = 0.014 * (0.25 + pRhythm * 0.75) * (0.4 + energy * 0.6);
          const beatSec = Math.max(0.36, 0.78 - pRhythm * 0.34);
          pulseSamples = Math.round(sr * beatSec);
        }
        softPulseEnv *= 0.9992;

        // Плавный слайд баса и аккордового пэда к текущему аккорду.
        const chord = CHORD_PROGRESSION[chordIdx];
        bassFreq += (chord.bass - bassFreq) * bassGlide;
        padFreq0 += (chord.pad[0] - padFreq0) * padGlide;
        padFreq1 += (chord.pad[1] - padFreq1) * padGlide;
        padFreq2 += (chord.pad[2] - padFreq2) * padGlide;
        bassPulseEnv = bassPulseEnv * 0.99996 + 0.68 * 0.00004;

        // Слой 1: глубокий тёплый слайд-бас + эволюционирующий аккордовый пэд.
        const brA = 0.5 + 0.5 * padBreatheA.next(0.061, 'sine');
        const brB = 0.5 + 0.5 * padBreatheB.next(0.037, 'sine');
        const shimmer = inst.shimmerHz > 0 ? (0.82 + 0.18 * shimmerOsc.next(inst.shimmerHz, 'sine')) : 1.0;

        const bassAmp = 0.095 * (0.50 + 0.50 * depth) * (0.55 + 0.45 * energy) * bassPulseEnv;
        const bassSig = (bassOsc1.next(bassFreq, 'sine') + bassOsc2.next(bassFreq * 2.0, 'sine') * (0.22 + 0.12 * warmth)) * bassAmp;

        const padAmp = inst.padGain * (0.45 + 0.55 * energy) * (0.55 + 0.45 * depth);
        const pad0 = padOsc0.next(padFreq0, 'sine') * (0.65 + 0.35 * brA);
        const pad1 = padOsc1.next(padFreq1, 'sine') * (0.45 + 0.55 * brB) * 0.65;
        const pad2 = padOsc2.next(padFreq2, 'sine') * (0.30 + 0.70 * brA * brB) * (0.32 + 0.25 * pValence);

        let sumL = bassSig + (pad0 * 0.52 + pad1 * 0.46 + pad2 * 0.58) * padAmp;
        let sumR = bassSig + (pad0 * 0.48 + pad1 * 0.54 + pad2 * 0.42) * padAmp;

        // Слой 2: полифонические голоса выбранного инструмента.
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
          vOvertoneEnv[v] *= inst.overtoneDecay;

          const f = vFreq[v];
          const p1 = vPhase1[v];
          const p2 = vPhase2[v];
          const fundamental = Math.sin(p1 * Math.PI * 2);
          const overtone = Math.sin(p2 * Math.PI * 2) * (inst.overtoneGain * (1 - warmth * 0.4)) * vOvertoneEnv[v] * shimmer;
          const tone = (fundamental + overtone) * vEnv[v] * vVel[v];

          const pan = vPan[v];
          sumL += tone * (1 - pan);
          sumR += tone * pan;

          vPhase1[v] = p1 + f * invSr;
          if (vPhase1[v] >= 1) vPhase1[v] -= 1;
          vPhase2[v] = p2 + (f * inst.overtoneRatio) * invSr;
          if (vPhase2[v] >= 1) vPhase2[v] -= 1;
        }

        // Слой 3: деликатный воздух / дождь и ветер (для rain-wind усиливается органически).
        let rawTex = 0;
        if (noiseLayers >= 1) rawTex += noise.brown() * nw[2] * (0.5 + 0.5 * depth);
        if (noiseLayers >= 2) rawTex += noise.pink() * nw[1] * (0.4 + 0.6 * pOrganic);
        if (noiseLayers >= 3) rawTex += noise.white() * nw[0] * 0.35;
        noiseLpf = noiseLpf * 0.94 + rawTex * 0.06;
        const pulseTex = noise.pink() * softPulseEnv;
        const air = noiseLpf * inst.airGain * (0.4 + 0.6 * brB) + pulseTex;

        const dryL = sumL + air;
        const dryR = sumR + air * 0.95;

        // Тёплый открытый фильтр (адаптируется под выбранный инструмент).
        const cutoffHz = inst.cutoffBaseHz + (1 - warmth * 0.45) * (900 + energy * 1300);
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

    setInstrument(instrument: AudioInstrumentId): void {
      if (!isAudioInstrumentId(instrument)) return;
      currentInstrumentId = instrument;
      inst = AUDIO_INSTRUMENT_PROFILES[instrument];
    },

    instrument(): AudioInstrumentId {
      return currentInstrumentId;
    },

    reset(nextSeed: number): void {
      noise.reset(nextSeed);
      noteRng.reset(nextSeed ^ 0x4a7b2c);
      bassOsc1.reset(0.0);
      bassOsc2.reset(0.0);
      padOsc0.reset(0.0);
      padOsc1.reset(0.33);
      padOsc2.reset(0.67);
      padBreatheA.reset(0.11);
      padBreatheB.reset(0.47);
      shimmerOsc.reset(0.25);
      chordIdx = 0;
      samplesUntilChord = Math.round(sr * 4.0);
      bassFreq = CHORD_PROGRESSION[0].bass;
      padFreq0 = CHORD_PROGRESSION[0].pad[0];
      padFreq1 = CHORD_PROGRESSION[0].pad[1];
      padFreq2 = CHORD_PROGRESSION[0].pad[2];
      bassPulseEnv = 1.0;
      phraseNotesLeft = 3;
      pulseSamples = Math.round(sr * 0.5);
      softPulseEnv = 0;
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
    this.scale = [146.83, 220.0, 293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.25, 739.99, 880.0];
    this.chords = [
      { bass: 73.42,  pad: [146.83, 220.00, 369.99], tones: [2, 4, 5, 7, 8] },
      { bass: 123.47, pad: [123.47, 185.00, 293.66], tones: [1, 2, 4, 6, 7] },
      { bass: 98.00,  pad: [146.83, 246.94, 369.99], tones: [0, 2, 4, 6, 8] },
      { bass: 110.00, pad: [164.81, 220.00, 329.63], tones: [1, 3, 5, 7, 8] }
    ];
    this.chordIdx = 0;
    this.untilChord = 192000;
    this.bassF = 73.42; this.bassP1 = 0; this.bassP2 = 0; this.bassEnv = 1.0;
    this.pF0 = 146.83; this.pF1 = 220.0; this.pF2 = 369.99;
    this.phraseLeft = 3;
    this.untilPulse = 24000; this.pulseEnv = 0;
    this.instruments = {
      'felt-piano':    { ovR: 2.0,   ovG: 0.24, ovD: 0.99982, aMin: 0.035, aMax: 0.070, dSec: 2.6, padG: 0.045, nG: 1.0,  airG: 0.015, intS: 1.0,  minI: 1, maxI: 9,  shHz: 0 },
      'singing-bowl':  { ovR: 2.756, ovG: 0.30, ovD: 0.99996, aMin: 0.16,  aMax: 0.34,  dSec: 4.8, padG: 0.062, nG: 0.95, airG: 0.010, intS: 1.65, minI: 0, maxI: 6,  shHz: 1.6 },
      'kalimba-water': { ovR: 2.0,   ovG: 0.34, ovD: 0.99955, aMin: 0.008, aMax: 0.018, dSec: 1.5, padG: 0.024, nG: 1.05, airG: 0.012, intS: 0.75, minI: 3, maxI: 10, shHz: 0 },
      'warm-strings':  { ovR: 1.501, ovG: 0.36, ovD: 0.99997, aMin: 0.42,  aMax: 0.78,  dSec: 4.2, padG: 0.075, nG: 0.88, airG: 0.009, intS: 1.5,  minI: 0, maxI: 7,  shHz: 0.45 },
      'rain-wind':     { ovR: 2.0,   ovG: 0.16, ovD: 0.99940, aMin: 0.012, aMax: 0.025, dSec: 1.1, padG: 0.018, nG: 0.45, airG: 0.11,  intS: 1.9,  minI: 4, maxI: 10, shHz: 0 }
    };
    this.inst = this.instruments[opts.instrument] || this.instruments['felt-piano'];
    this.pad0 = 0; this.pad1 = 0.33; this.pad2 = 0.67;
    this.brA = 0.11; this.brB = 0.47; this.shP = 0.25;
    this.noiseLP = 0; this.brown = 0;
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
      } else if (msg.type === 'instrument' && typeof msg.value === 'string' && this.instruments[msg.value]) {
        this.inst = this.instruments[msg.value];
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

    const inst = this.inst;
    const bassGlide = 1 - Math.exp(-1 / (sr * 0.32));
    const padGlide = 1 - Math.exp(-1 / (sr * 0.65));
    for (let i = 0; i < n; i += 1) {
      this.master = this.master * ramp + this.targetMaster * (1 - ramp);
      this.untilChord -= 1;
      if (this.untilChord <= 0) {
        this.chordIdx = (this.chordIdx + 1) & 3;
        this.bassEnv = 1.0;
        this.untilChord = Math.round(sr * Math.max(3.2, 4.6 - p.motion * 1.0));
      }
      const ch = this.chords[this.chordIdx];
      this.bassF += (ch.bass - this.bassF) * bassGlide;
      this.pF0 += (ch.pad[0] - this.pF0) * padGlide;
      this.pF1 += (ch.pad[1] - this.pF1) * padGlide;
      this.pF2 += (ch.pad[2] - this.pF2) * padGlide;
      this.bassEnv = this.bassEnv * 0.99996 + 0.68 * 0.00004;

      this.untilNote -= 1;
      if (this.untilNote <= 0) {
        const v = this.nextV;
        this.nextV = (this.nextV + 1) & 3;
        let idx;
        if (this.nextRand() < 0.68) {
          idx = ch.tones[Math.floor(this.nextRand() * ch.tones.length)];
          idx = Math.max(inst.minI, Math.min(inst.maxI, idx));
        } else {
          const step = Math.round((this.nextRand() - 0.48) * 4);
          idx = Math.max(inst.minI, Math.min(inst.maxI, this.lastIdx + (step || 1)));
        }
        this.lastIdx = idx;
        this.vF[v] = this.scale[idx];
        this.vP1[v] = 0; this.vP2[v] = 0;
        this.vE[v] = 0; this.vO[v] = 1; this.vSt[v] = 1;
        this.vA[v] = 1 / Math.max(1, sr * (inst.aMin + p.warmth * (inst.aMax - inst.aMin)));
        this.vD[v] = Math.exp(-1 / (sr * inst.dSec));
        this.vPan[v] = 0.28 + this.nextRand() * 0.44;
        this.vVel[v] = (0.16 + p.energy * 0.12) * inst.nG;
        this.phraseLeft -= 1;
        if (this.phraseLeft <= 0) {
          this.phraseLeft = 2 + Math.floor(this.nextRand() * 3);
          this.untilNote = Math.round(sr * (1.1 + this.nextRand() * 0.7) * inst.intS);
        } else {
          this.untilNote = Math.round(sr * (0.34 + this.nextRand() * 0.28) * inst.intS);
        }
      }

      this.untilPulse -= 1;
      if (this.untilPulse <= 0) {
        this.pulseEnv = 0.014 * (0.25 + p.rhythm * 0.75) * (0.4 + p.energy * 0.6);
        this.untilPulse = Math.round(sr * Math.max(0.36, 0.76 - p.rhythm * 0.32));
      }
      this.pulseEnv *= 0.9992;

      const bA = 0.5 + 0.5 * Math.sin(this.brA * 6.28318530718);
      const bB = 0.5 + 0.5 * Math.sin(this.brB * 6.28318530718);
      const sh = inst.shHz > 0 ? (0.82 + 0.18 * Math.sin(this.shP * 6.28318530718)) : 1.0;
      const bAmp = 0.095 * (0.5 + 0.5 * p.depth) * (0.55 + 0.45 * p.energy) * this.bassEnv;
      const bass = (Math.sin(this.bassP1 * 6.28318530718) + Math.sin(this.bassP2 * 6.28318530718) * (0.22 + 0.12 * p.warmth)) * bAmp;
      const pAmp = inst.padG * (0.5 + 0.5 * p.energy);
      const wn = this.nextRand() * 2 - 1;
      this.brown = Math.max(-1, Math.min(1, this.brown * 0.992 + wn * 0.035));
      this.noiseLP = this.noiseLP * 0.93 + (this.brown * 0.65 + wn * 0.35) * 0.07;
      const air = this.noiseLP * inst.airG * (0.45 + 0.55 * bB) + wn * this.pulseEnv;
      let l = bass + (Math.sin(this.pad0 * 6.28318530718) * 0.55 + Math.sin(this.pad1 * 6.28318530718) * 0.35 * bB) * pAmp + air;
      let r = bass + (Math.sin(this.pad0 * 6.28318530718) * 0.45 + Math.sin(this.pad2 * 6.28318530718) * 0.35 * bA) * pAmp + air * 0.95;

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
        this.vO[v] *= inst.ovD;
        const tone = (Math.sin(this.vP1[v] * 6.28318530718) + Math.sin(this.vP2[v] * 6.28318530718) * inst.ovG * this.vO[v] * sh) * this.vE[v] * this.vVel[v];
        l += tone * (1 - this.vPan[v]);
        r += tone * this.vPan[v];
        this.vP1[v] += this.vF[v] * invSr; if (this.vP1[v] >= 1) this.vP1[v] -= 1;
        this.vP2[v] += this.vF[v] * inst.ovR * invSr; if (this.vP2[v] >= 1) this.vP2[v] -= 1;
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

      this.bassP1 += this.bassF * invSr; if (this.bassP1 >= 1) this.bassP1 -= 1;
      this.bassP2 += this.bassF * 2 * invSr; if (this.bassP2 >= 1) this.bassP2 -= 1;
      this.pad0 += this.pF0 * invSr; if (this.pad0 >= 1) this.pad0 -= 1;
      this.pad1 += this.pF1 * invSr; if (this.pad1 >= 1) this.pad1 -= 1;
      this.pad2 += this.pF2 * invSr; if (this.pad2 >= 1) this.pad2 -= 1;
      this.brA += 0.061 * invSr; if (this.brA >= 1) this.brA -= 1;
      this.brB += 0.037 * invSr; if (this.brB >= 1) this.brB -= 1;
      if (inst.shHz > 0) { this.shP += inst.shHz * invSr; if (this.shP >= 1) this.shP -= 1; }
    }
    return true;
  }
}
registerProcessor('${AUDIO_WORKLET_PROCESSOR_NAME}', SenseFoundationAudioProcessor);
`;
