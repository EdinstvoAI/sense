import { createRichSoundSampler, resolveProfileId } from './.generated/examples/profile-prototype/probe.js';

const turn = 2 * Math.PI;
const panScale = Math.PI / 4;

class ProfileOscillator extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    const { initial, pending, epoch, profile = 'fluid', seed } = processorOptions;
    this.profile = resolveProfileId(profile);
    this.seed = seed;
    this.segment = initial;
    this.pending = pending;
    this.authorized = Boolean(pending);
    this.epoch = epoch;
    this.phases = new Float64Array(4);
    this.blocks = 0;
    this.richSampler = createRichSoundSampler(this.profile, this.seed);
    this.richA = {
      frequency: 110, gain: 0.14, pan: 0, harmonicRichness: 0.6, harmonicSpread: 0.2,
      filterCutoffHz: 900, filterResonance: 0.3, textureNoiseGain: 0.12,
      envelopeAttackSec: 0.25, envelopeReleaseSec: 0.6,
      pulseDepth: 0.25, stereoWidth: 0.5, reverbMix: 0.4,
    };
    this.richB = { ...this.richA };
    this.noiseState = 0x12345678;
    this.pink0 = 0;
    this.pink1 = 0;
    this.pink2 = 0;
    // Состояние 2-полюсного State-Variable фильтра (lowpass + bandpass) для левого и правого каналов.
    this.svfLowL = 0;
    this.svfBandL = 0;
    this.svfLowR = 0;
    this.svfBandR = 0;
    // Предвыделенные линии задержки для стерео-диффузии (без аллокаций в process()).
    this.delayLenL = Math.max(256, Math.round(sampleRate * 0.037));
    this.delayLenR = Math.max(256, Math.round(sampleRate * 0.053));
    this.delayBufL = new Float32Array(this.delayLenL);
    this.delayBufR = new Float32Array(this.delayLenR);
    this.delayIdxL = 0;
    this.delayIdxR = 0;
    this.clock = typeof globalThis.performance?.now === 'function' ? globalThis.performance : null;
    this.maxProcessingMs = 0;
    this.overBudget = 0;
    this.fault = false;
    this.port.onmessage = ({ data }) => {
      const now = currentFrame / sampleRate - this.epoch;
      if (data.type === 'fault') this.fault = true;
      if (data.type === 'authorize' && this.pending?.at === data.at && now < data.at) this.authorized = true;
      if (data.type !== 'transition') return;
      if (now >= data.transition.at) {
        this.port.postMessage({ type: 'expired', at: data.transition.at });
        return;
      }
      this.pending = data.transition;
      this.authorized = false;
      this.port.postMessage({ type: 'staged', at: data.transition.at });
    };
  }

  controls(time, richOutput) {
    const segment = this.authorized && this.pending && time >= this.pending.at ? this.pending : this.segment;
    this.richSampler(segment, Math.max(0, time), richOutput);
  }

  nextPinkNoise() {
    let x = this.noiseState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.noiseState = x;
    const white = (x >>> 0) / 0x80000000 - 1;
    this.pink0 = 0.997 * this.pink0 + white * 0.029;
    this.pink1 = 0.985 * this.pink1 + white * 0.032;
    this.pink2 = 0.950 * this.pink2 + white * 0.048;
    return this.pink0 + this.pink1 + this.pink2 + white * 0.018;
  }

  process(_inputs, outputs) {
    const left = outputs[0][0];
    const right = outputs[0][1];
    const start = currentFrame / sampleRate - this.epoch;
    const end = start + left.length / sampleRate;
    if (end <= 0) return true;
    try {
      if (this.fault) throw new Error('Введённый отказ аудиопроцессора.');
      const measure = this.clock?.now();
      const ra = this.richA;
      const rb = this.richB;
      this.controls(start, ra);
      this.controls(end, rb);

      const panA = (ra.pan * ra.stereoWidth + 1) * panScale;
      const panB = (rb.pan * rb.stereoWidth + 1) * panScale;
      const leftA = Math.cos(panA) * ra.gain;
      const leftB = Math.cos(panB) * rb.gain;
      const rightA = Math.sin(panA) * ra.gain;
      const rightB = Math.sin(panB) * rb.gain;
      const invLen = 1 / left.length;

      for (let index = 0; index < left.length; index += 1) {
        const time = start + index / sampleRate;
        if (time < 0) continue;
        const mix = index * invLen;

        const freq = ra.frequency + (rb.frequency - ra.frequency) * mix;
        const spread = ra.harmonicSpread + (rb.harmonicSpread - ra.harmonicSpread) * mix;
        const richness = ra.harmonicRichness + (rb.harmonicRichness - ra.harmonicRichness) * mix;
        const cutoff = ra.filterCutoffHz + (rb.filterCutoffHz - ra.filterCutoffHz) * mix;
        const resonance = ra.filterResonance + (rb.filterResonance - ra.filterResonance) * mix;
        const noiseAmt = ra.textureNoiseGain + (rb.textureNoiseGain - ra.textureNoiseGain) * mix;
        const attack = Math.max(0.04, ra.envelopeAttackSec + (rb.envelopeAttackSec - ra.envelopeAttackSec) * mix);
        const release = ra.envelopeReleaseSec + (rb.envelopeReleaseSec - ra.envelopeReleaseSec) * mix;
        const releaseScale = Math.min(1, 0.65 + 0.35 * (release / 1.8));
        const pulseAmt = ra.pulseDepth + (rb.pulseDepth - ra.pulseDepth) * mix;
        const reverbAmt = ra.reverbMix + (rb.reverbMix - ra.reverbMix) * mix;

        const fade = Math.min(1, time / attack);
        const detune = 1 + 0.006 * spread;
        const breath = 1 - 0.25 * pulseAmt * (0.5 - 0.5 * Math.sin(time * 1.4));

        // 4 согласованных гармонических/резонансных голоса.
        const v0 = Math.sin(this.phases[0]);
        const v1 = Math.sin(this.phases[1]) * (0.42 * richness);
        const v2 = Math.sin(this.phases[2]) * (0.28 * richness);
        const v3 = Math.sin(this.phases[3]) * (0.22 * richness);
        const harmonicCore = (v0 + v1 + v2 + v3) * 0.52;

        // Мягкий фильтрованный воздушный слой.
        const pink = this.nextPinkNoise() * noiseAmt * 0.65;
        const rawLeft = (harmonicCore + pink) * breath * fade;
        const rawRight = (harmonicCore + Math.sin(this.phases[3] + 0.7) * 0.12 * richness - pink * 0.6) * breath * fade;

        // Резонансный State-Variable фильтр (ограниченный f <= 0.45 для устойчивости).
        const f = Math.min(0.45, 2 * Math.sin((Math.PI * Math.min(cutoff, sampleRate * 0.22)) / sampleRate));
        const q = Math.max(0.25, 1.15 - 0.75 * resonance);

        this.svfLowL += f * this.svfBandL;
        const hpL = rawLeft - this.svfLowL - q * this.svfBandL;
        this.svfBandL += f * hpL;

        this.svfLowR += f * this.svfBandR;
        const hpR = rawRight - this.svfLowR - q * this.svfBandR;
        this.svfBandR += f * hpR;

        const filteredL = this.svfLowL + 0.18 * resonance * this.svfBandL;
        const filteredR = this.svfLowR + 0.18 * resonance * this.svfBandR;

        // Стерео-диффузия (reverbMix + releaseScale).
        const delayedL = this.delayBufL[this.delayIdxL];
        const delayedR = this.delayBufR[this.delayIdxR];
        const feedback = 0.28 * releaseScale * reverbAmt;
        this.delayBufL[this.delayIdxL] = filteredL + delayedR * feedback;
        this.delayBufR[this.delayIdxR] = filteredR + delayedL * feedback;
        this.delayIdxL = (this.delayIdxL + 1) % this.delayLenL;
        this.delayIdxR = (this.delayIdxR + 1) % this.delayLenR;

        const wetL = filteredL * (1 - 0.25 * reverbAmt) + delayedL * (0.35 * reverbAmt);
        const wetR = filteredR * (1 - 0.25 * reverbAmt) + delayedR * (0.35 * reverbAmt);

        const outL = Math.tanh(wetL * (leftA + (leftB - leftA) * mix) * 1.5);
        const outR = Math.tanh(wetR * (rightA + (rightB - rightA) * mix) * 1.5);
        left[index] = Number.isFinite(outL) ? outL : 0;
        right[index] = Number.isFinite(outR) ? outR : 0;

        const baseInc = turn * freq / sampleRate;
        this.phases[0] = (this.phases[0] + baseInc) % turn;
        this.phases[1] = (this.phases[1] + baseInc * 1.5) % turn;
        this.phases[2] = (this.phases[2] + baseInc * 2.0) % turn;
        this.phases[3] = (this.phases[3] + baseInc * detune) % turn;
      }

      if (this.pending && end >= this.pending.at) {
        const at = this.pending.at;
        if (this.authorized) this.segment = this.pending;
        this.port.postMessage({ type: this.authorized ? 'applied' : 'expired', at });
        this.pending = null;
        this.authorized = false;
      }
      this.blocks += 1;
      if (measure !== undefined) {
        const elapsed = this.clock.now() - measure;
        if (elapsed > this.maxProcessingMs) this.maxProcessingMs = elapsed;
        if (elapsed > 1000 * left.length / sampleRate) this.overBudget += 1;
      }
      if (this.blocks % 12 === 0) {
        this.port.postMessage({
          type: 'sample', time: end, controls: { ...rb }, profile: this.profile, seed: this.seed, blocks: this.blocks,
          maxProcessingMs: this.clock ? this.maxProcessingMs : null,
          overBudget: this.clock ? this.overBudget : null,
        });
      }
      return true;
    } catch (error) {
      this.port.postMessage({ type: 'error', message: String(error) });
      return false;
    }
  }
}

registerProcessor('profile-oscillator', ProfileOscillator);
