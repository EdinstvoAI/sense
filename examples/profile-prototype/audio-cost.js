import { performance, PerformanceObserver } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { base, createRichSoundSampler, createSoundSampler, initialTrajectory, next, prepareTransition, probePlan, sampleSpace, soundControls } from './.generated/examples/profile-prototype/probe.js';

const segment = prepareTransition(initialTrajectory(probePlan.spatialSeed, base), 1, next, 0.7);
const scratch = createSoundSampler();
const first = { frequency: 0, gain: 0, pan: 0 };
const last = { ...first };
const budgetMs = 128 / 48000 * 1000;

async function measure(sample) {
  const gc = [];
  const observer = new PerformanceObserver((batch) => gc.push(...batch.getEntries()));
  for (let i = 0; i < 5000; i += 1) sample(i * budgetMs / 1000);
  observer.observe({ entryTypes: ['gc'] });
  const start = performance.now();
  const times = new Float64Array(30000);
  for (let i = 0; i < times.length; i += 1) {
    const begin = performance.now();
    sample(i * budgetMs / 1000);
    times[i] = performance.now() - begin;
  }
  const sumMs = performance.now() - start;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  observer.disconnect();
  const collections = gc.filter((entry) => entry.startTime >= start && entry.startTime <= start + sumMs);
  times.sort();
  return { observations: times.length, p50Ms: times[Math.ceil(times.length * 0.5) - 1],
    p95Ms: times[Math.ceil(times.length * 0.95) - 1], p99Ms: times[Math.ceil(times.length * 0.99) - 1],
    sinceStartMs: sumMs, gc: collections.length, gcMs: collections.reduce((sum, entry) => sum + entry.duration, 0),
    samplesOverBudget: times.filter((value) => value > budgetMs).length };
}

const checkedSnapshots = await measure((time) => {
  soundControls(sampleSpace(segment, time));
  soundControls(sampleSpace(segment, time + budgetMs / 1000));
});
const reusableBuffers = await measure((time) => {
  scratch(segment, time, first);
  scratch(segment, time + budgetMs / 1000, last);
});
const richSampler = createRichSoundSampler('fluid', probePlan.spatialSeed);
const richBuffers = await measure((time) => {
  richSampler(segment, time, first);
  richSampler(segment, time + budgetMs / 1000, last);
});

// Измеряем тот же JS-процессор, который загружает браузер; port моделирует стоимость копирования сообщения в Node.
async function measureProcessor(moduleUrl) {
  let Processor;
  globalThis.sampleRate = 48000;
  globalThis.currentFrame = 0;
  globalThis.AudioWorkletProcessor = class {
    port = { postMessage: (message) => { structuredClone(message); } };
  };
  globalThis.registerProcessor = (_name, implementation) => { Processor = implementation; };
  await import(moduleUrl);
  const instance = new Processor({ processorOptions: {
    initial: initialTrajectory(probePlan.spatialSeed, base), pending: segment, epoch: 0,
    profile: 'fluid', seed: probePlan.spatialSeed,
  } });
  // В браузере доступ к performance зависит от AudioWorkletGlobalScope. Замеряем process снаружи.
  instance.clock = null;
  const inputs = [];
  const outputs = [[new Float32Array(128), new Float32Array(128)]];
  let nonZero = false;
  const timing = await measure(() => {
    if (!instance.process(inputs, outputs)) throw new Error('Пробный DSP прекратил обработку.');
    nonZero ||= Math.abs(outputs[0][0][64]) > 1e-4;
    globalThis.currentFrame += 128;
  });
  if (!nonZero) throw new Error('Пробный DSP не выдал ненулевой сигнал.');
  return timing;
}

const previous = process.argv[2];
const previousDSP = previous ? await measureProcessor(pathToFileURL(resolve(previous)).href) : null;
const currentDSP = await measureProcessor(new URL('./oscillator.js', import.meta.url).href);
console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, budgetMs,
  checkedSnapshots, reusableBuffers, richBuffers, previousDSP, currentDSP }));
