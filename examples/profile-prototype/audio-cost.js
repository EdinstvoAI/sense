import { performance, PerformanceObserver } from 'node:perf_hooks';
import { base, createSoundSampler, initialTrajectory, next, prepareTransition, probePlan, sampleSpace, soundControls } from './.generated/examples/profile-prototype/probe.js';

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
console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, budgetMs, checkedSnapshots, reusableBuffers }));
