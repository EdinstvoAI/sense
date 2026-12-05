import { sampleSpace, soundControls } from './.generated/examples/profile-prototype/probe.js';

const turn = 2 * Math.PI;
const panScale = Math.PI / 4;

class ProfileOscillator extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    const { initial, pending, epoch } = processorOptions;
    this.segment = initial;
    this.pending = pending;
    this.epoch = epoch;
    this.phase = 0;
    this.blocks = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type !== 'transition') return;
      if (currentFrame / sampleRate - this.epoch >= data.transition.at) {
        this.port.postMessage({ type: 'late', at: data.transition.at });
        return;
      }
      this.pending = data.transition;
      this.port.postMessage({ type: 'staged', at: data.transition.at });
    };
  }

  controls(time) {
    const segment = this.pending && time >= this.pending.at ? this.pending : this.segment;
    return soundControls(sampleSpace(segment, Math.max(0, time)));
  }

  process(_inputs, outputs) {
    const [left, right] = outputs[0];
    const start = currentFrame / sampleRate - this.epoch;
    const end = start + left.length / sampleRate;
    if (end <= 0) return true;
    try {
      const a = this.controls(start);
      const b = this.controls(end);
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
        this.segment = this.pending;
        this.pending = null;
      }
      this.blocks += 1;
      if (this.blocks % 12 === 0) this.port.postMessage({ type: 'sample', time: end, controls: b, blocks: this.blocks });
      return true;
    } catch (error) {
      this.port.postMessage({ type: 'error', message: String(error) });
      return false;
    }
  }
}

registerProcessor('profile-oscillator', ProfileOscillator);
