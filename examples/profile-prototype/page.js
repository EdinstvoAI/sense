import { createProfileRegistry } from './.generated/packages/profiles/src/index.js';
import { probeProfile, sampleTransition } from './.generated/examples/profile-prototype/probe.js';
import { createField } from './field.js';

const canvas = document.querySelector('canvas');
const status = document.querySelector('#status');
const method = document.querySelector('#method');
const quality = document.querySelector('#quality');
const startButton = document.querySelector('#start');
const updateButton = document.querySelector('#update');
const stopButton = document.querySelector('#stop');
const base = Object.freeze({
  energy: 0.25, valence: 0.57, tension: 0.18, warmth: 0.7, depth: 0.72, density: 0.45,
  organic: 0.7, motion: 0.35, complexity: 0.42, rhythm: 0.45, variation: 0.3,
});
const next = Object.freeze({
  energy: 0.65, valence: 0.72, tension: 0.35, warmth: 0.5, depth: 0.55, density: 0.7,
  organic: 0.45, motion: 0.6, complexity: 0.55, rhythm: 0.67, variation: 0.6,
});
const registry = createProfileRegistry();
const registration = registry.register(probeProfile);
const scene = { version: 1, seed: 13605, context: { version: 1, profile: 'fluid', parameters: base } };
const plan = registry.plan(scene);
const definition = registry.resolve(scene.context.profile);
if (!registration.ok || !plan.ok || !definition.ok) throw new Error('Пробный профиль недоступен.');

let active;
let lastReport = null;

function sample(time, parameters) {
  return definition.value.sample({ sessionSeconds: time, seed: plan.value.spatialSeed, effective: parameters });
}

function controls(space) {
  return {
    frequency: 105 + 75 * space.activity + 12 * (plan.value.audio.seed / 0x100000000),
    gain: 0.035 + 0.015 * space.spread,
    pan: (space.depth - 0.5) * 0.75,
  };
}

function sizeCanvas() {
  const reduced = quality.value === 'low';
  canvas.width = reduced ? 384 : 640;
  canvas.height = reduced ? 216 : 360;
}

function append(samples, sample) {
  if (samples.length < 4096) samples.push(sample);
}

function aggregate(samples) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    median: sorted[Math.floor((sorted.length - 1) / 2)],
    p95: sorted[Math.floor((sorted.length - 1) * 0.95)],
  };
}

function report(session) {
  return {
    frames: session.frames,
    intervals: aggregate(session.intervals),
    submission: aggregate(session.submission),
    gpu: aggregate(session.gpu),
    audio: session.audio.state,
    sampleRate: session.audio.sampleRate,
    audibleSamples: session.audibleSamples,
    renderer: session.field.renderer,
    productionTime: Math.max(0, session.audio.currentTime - session.epoch),
    updates: session.updates,
    activeEnergy: session.activeEnergy,
    activeFrequency: session.activeFrequency,
    audioFrequency: session.oscillator.frequency.value,
  };
}

function render(session, stamp) {
  if (active !== session) return;
  const time = session.audio.currentTime - session.epoch;
  if (time >= 0) {
    if (session.lastFrame !== null) append(session.intervals, stamp - session.lastFrame);
    session.lastFrame = stamp;
    if (session.transition && time >= session.transition.at + session.transition.duration) {
      session.parameters = session.transition.to;
      session.transition = null;
      session.updates += 1;
      updateButton.disabled = false;
      status.value = 'Параметры обновлены. Звук и графика продолжаются.';
    }
    const transition = session.transition;
    const effective = transition
      ? sampleTransition(transition.from, transition.to, (time - transition.at) / transition.duration)
      : session.parameters;
    const frame = sample(time, effective);
    session.activeEnergy = effective.energy;
    session.activeFrequency = controls(frame).frequency;
    const start = performance.now();
    const gpuMs = session.field.draw(time, frame, plan.value.graphics.seed, Number(method.value));
    append(session.submission, performance.now() - start);
    if (gpuMs !== null) append(session.gpu, gpuMs);
    session.frames += 1;
    if (session.frames % 10 === 0) {
      session.analyser.getFloatTimeDomainData(session.samples);
      if (session.samples.some((value) => Math.abs(value) > 0.001)) session.audibleSamples += 1;
    }
  }
  session.frameRequest = requestAnimationFrame((nextStamp) => render(session, nextStamp));
}

async function start() {
  startButton.disabled = true;
  let audio;
  let field;
  try {
    audio = new AudioContext();
    await audio.resume();
    sizeCanvas();
    field = createField(canvas);
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    const pan = audio.createStereoPanner();
    const analyser = audio.createAnalyser();
    analyser.fftSize = 128;
    oscillator.connect(pan).connect(gain).connect(analyser).connect(audio.destination);
    const initial = controls(sample(0, base));
    const epoch = audio.currentTime + 0.08;
    oscillator.frequency.setValueAtTime(initial.frequency, epoch);
    pan.pan.setValueAtTime(initial.pan, epoch);
    gain.gain.setValueAtTime(0, audio.currentTime);
    gain.gain.linearRampToValueAtTime(initial.gain, epoch + 0.06);
    oscillator.start(epoch);
    active = {
      audio, field, oscillator, gain, pan, analyser, epoch, samples: new Float32Array(analyser.fftSize),
      parameters: base, transition: null, frameRequest: 0, lastFrame: null, frames: 0,
      intervals: [], submission: [], gpu: [], audibleSamples: 0, updates: 0,
      activeEnergy: base.energy, activeFrequency: initial.frequency,
    };
    updateButton.disabled = false;
    stopButton.disabled = false;
    status.value = 'Звук и графика запущены.';
    active.frameRequest = requestAnimationFrame((stamp) => render(active, stamp));
  } catch (error) {
    field?.dispose();
    if (audio) await audio.close();
    startButton.disabled = false;
    status.value = error instanceof Error ? error.message : 'Не удалось запустить прототип.';
  }
}

function update() {
  const session = active;
  if (!session || session.transition) return;
  const at = Math.max(0, session.audio.currentTime - session.epoch) + 0.1;
  const duration = 0.7;
  const to = session.parameters === base ? next : base;
  const schedule = { frequency: [], gain: [], pan: [] };
  for (let point = 0; point <= 24; point += 1) {
    const progress = point / 24;
    const parameters = sampleTransition(session.parameters, to, progress);
    const frame = controls(sample(at + progress * duration, parameters));
    for (const key of Object.keys(schedule)) schedule[key].push(frame[key]);
  }
  const start = session.epoch + at;
  session.oscillator.frequency.setValueCurveAtTime(new Float32Array(schedule.frequency), start, duration);
  session.pan.pan.setValueCurveAtTime(new Float32Array(schedule.pan), start, duration);
  session.gain.gain.setValueCurveAtTime(new Float32Array(schedule.gain), start, duration);
  session.transition = { from: session.parameters, to, at, duration };
  updateButton.disabled = true;
  status.value = 'Плавное обновление параметров.';
}

async function stop() {
  if (!active) return;
  const session = active;
  lastReport = report(session);
  active = undefined;
  cancelAnimationFrame(session.frameRequest);
  session.oscillator.disconnect();
  session.oscillator.stop();
  session.field.dispose();
  updateButton.disabled = true;
  stopButton.disabled = true;
  await session.audio.close();
  startButton.disabled = false;
  status.value = 'Остановлено.';
}

startButton.addEventListener('click', start);
updateButton.addEventListener('click', update);
stopButton.addEventListener('click', stop);
quality.addEventListener('change', sizeCanvas);
canvas.addEventListener('webglcontextlost', () => { void stop(); });
window.profileProbe = { report: () => active ? report(active) : lastReport };
