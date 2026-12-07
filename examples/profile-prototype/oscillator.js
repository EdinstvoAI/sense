import { createRichSoundSampler, createSoundSampler } from './.generated/examples/profile-prototype/probe.js';

const turn = 2 * Math.PI;
const panScale = Math.PI / 4;

class ProfileOscillator extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    const { initial, pending, epoch, profile = 'fluid' } = processorOptions;
    this.segment = initial;
    this.pending = pending;
    this.authorized = Boolean(pending);
    this.epoch = epoch;
    this.phases = new Float64Array(4);
    this.blocks = 0;
    this.sampler = createSoundSampler();
    this.richSampler = createRichSoundSampler(profile);
    this.a = { frequency: 0, gain: 0, pan: 0 };
    this.b = { frequency: 0, gain: 0, pan: 0 };
    this.richA = {
      frequency: 110, gain: 0.14, pan: 0, harmonicRichness: 0.6, harmonicSpread: 0.2,
      filterCutoffHz: 900, filterResonance: 0.3, textureNoiseGain: 0.12,
      pulseDepth: 0.25, stereoWidth: 0.5, reverbMix: 0.4,
    };
    this.richB = { ...this.richA };
    this.noiseState = 0x12345678;
    this.pink0 = 0;
    this.pink1 = 0;
    this.pink2 = 0;
    this.lpLeft = 0;
    this.lpRight = 0;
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

  controls(time, output, richOutput) {
    const segment = this.authorized && this.pending && time >= this.pending.at ? this.pending : this.segment;
    const clampedTime = Math.max(0, time);
    this.sampler(segment, clampedTime, output);
    this.richSampler(segment, clampedTime, richOutput);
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
      const a = this.a;
      const b = this.b;
      const ra = this.richA;
      const rb = this.richB;
      this.controls(start, a, ra);
      this.controls(end, b, rb);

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
        const fade = Math.min(1, time / 0.14);

        const freq = ra.frequency + (rb.frequency - ra.frequency) * mix;
        const spread = ra.harmonicSpread + (rb.harmonicSpread - ra.harmonicSpread) * mix;
        const richness = ra.harmonicRichness + (rb.harmonicRichness - ra.harmonicRichness) * mix;
        const cutoff = ra.filterCutoffHz + (rb.filterCutoffHz - ra.filterCutoffHz) * mix;
        const noiseAmt = ra.textureNoiseGain + (rb.textureNoiseGain - ra.textureNoiseGain) * mix;
        const pulseAmt = ra.pulseDepth + (rb.pulseDepth - ra.pulseDepth) * mix;

        const detune = 1 + 0.006 * spread;
        const breath = 1 - 0.25 * pulseAmt * (0.5 - 0.5 * Math.sin(time * 1.4));

        // 4 согласованных гармонических/резонансных голоса: основной, мягкая квинта, октава и детюн-слой.
        const v0 = Math.sin(this.phases[0]);
        const v1 = Math.sin(this.phases[1]) * (0.42 * richness);
        const v2 = Math.sin(this.phases[2]) * (0.28 * richness);
        const v3 = Math.sin(this.phases[3]) * (0.22 * richness);
        const harmonicCore = (v0 + v1 + v2 + v3) * 0.52;

        // Мягкий фильтрованный воздушный слой (розовый шум через однополюсный фильтр).
        const pink = this.nextPinkNoise() * noiseAmt * 0.65;
        const alpha = Math.min(0.45, (turn * cutoff) / (sampleRate + turn * cutoff));
        const rawLeft = (harmonicCore + pink) * breath * fade;
        const rawRight = (harmonicCore + Math.sin(this.phases[3] + 0.7) * 0.12 * richness - pink * 0.6) * breath * fade;

        this.lpLeft += alpha * (rawLeft - this.lpLeft);
        this.lpRight += alpha * (rawRight - this.lpRight);

        const outL = Math.tanh(this.lpLeft * (leftA + (leftB - leftA) * mix) * 1.6);
        const outR = Math.tanh(this.lpRight * (rightA + (rightB - rightA) * mix) * 1.6);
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
          type: 'sample', time: end, controls: b, blocks: this.blocks,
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
