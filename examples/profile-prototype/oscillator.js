import { createSoundSampler } from './.generated/examples/profile-prototype/probe.js';

const turn = 2 * Math.PI;
const panScale = Math.PI / 4;

class ProfileOscillator extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    const { initial, pending, epoch } = processorOptions;
    this.segment = initial;
    this.pending = pending;
    this.authorized = Boolean(pending);
    this.epoch = epoch;
    this.phase = 0;
    this.blocks = 0;
    this.sampler = createSoundSampler();
    this.a = { frequency: 0, gain: 0, pan: 0 };
    this.b = { frequency: 0, gain: 0, pan: 0 };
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

  controls(time, output) {
    const segment = this.authorized && this.pending && time >= this.pending.at ? this.pending : this.segment;
    this.sampler(segment, Math.max(0, time), output);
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
      this.controls(start, a);
      this.controls(end, b);
      const panA = (a.pan + 1) * panScale;
      const panB = (b.pan + 1) * panScale;
      const leftA = Math.cos(panA) * a.gain;
      const leftB = Math.cos(panB) * b.gain;
      const rightA = Math.sin(panA) * a.gain;
      const rightB = Math.sin(panB) * b.gain;
      for (let index = 0; index < left.length; index += 1) {
        const time = start + index / sampleRate;
        if (time < 0) continue;
        const mix = index / left.length;
        const sample = Math.sin(this.phase) * Math.min(1, time / 0.06);
        left[index] = sample * (leftA + (leftB - leftA) * mix);
        right[index] = sample * (rightA + (rightB - rightA) * mix);
        this.phase += turn * (a.frequency + (b.frequency - a.frequency) * mix) / sampleRate;
        if (this.phase >= turn) this.phase -= turn;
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
        this.port.postMessage({ type: 'sample', time: end, controls: b, blocks: this.blocks,
          maxProcessingMs: this.clock ? this.maxProcessingMs : null, overBudget: this.clock ? this.overBudget : null });
      }
      return true;
    } catch (error) {
      this.port.postMessage({ type: 'error', message: String(error) });
      return false;
    }
  }
}

registerProcessor('profile-oscillator', ProfileOscillator);
