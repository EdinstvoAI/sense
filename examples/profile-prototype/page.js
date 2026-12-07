import {
  base, createGraphicsSampler, createRichSoundSampler, initialTrajectory, next, prepareTransition,
  probePlan, resolveProfileId,
} from './.generated/examples/profile-prototype/probe.js';
import { createField } from './field.js';
import { createStatistics } from './statistics.js';

const canvas = document.querySelector('canvas');
const status = document.querySelector('#status');
const method = document.querySelector('#method');
const profileSelect = document.querySelector('#profile');
const quality = document.querySelector('#quality');
const startButton = document.querySelector('#start');
const updateButton = document.querySelector('#update');
const stopButton = document.querySelector('#stop');
const oscillatorUrl = new URL('./oscillator.js', import.meta.url);
const resources = { contexts: 0, fields: 0, nodes: 0, frameRequests: 0 };
let active;
let preparing;
let lastReport = null;
let lost = false;
let fault = null;

function sizeCanvas() {
  const reduced = quality.value === 'low';
  canvas.width = reduced ? 384 : 640;
  canvas.height = reduced ? 216 : 360;
}

function report(session) {
  if (!session) return lastReport;
  const intervals = session.intervals.report();
  return {
    frames: session.frames, intervals, submission: session.submission.report(), gpu: session.gpu.report(),
    frameGaps: intervals.all?.gaps ?? 0,
    skippedFrames: session.skippedFrames,
    audio: session.audio.state, sampleRate: session.audio.sampleRate, audibleSamples: session.audibleSamples,
    renderer: session.field.renderer, features: session.field.features,
    profile: session.profile, seed: session.seed, lastGraphics: session.lastGraphics,
    productionTime: Math.max(0, session.audio.currentTime - session.epoch),
    updates: session.updates, activeEnergy: session.activeEnergy,
    maxControlError: session.maxControlError, audioChecks: session.audioChecks, lastAudio: session.lastAudio,
    issue: session.issue, expiredUpdates: session.expiredUpdates,
  };
}

function segmentAt(session, time) {
  if (session.pending?.applied && time >= session.pending.transition.at) return session.pending.transition;
  return time >= session.segment.at ? session.segment : (session.previous ?? session.segment);
}

function requestFrame(session) {
  session.frameRequest = requestAnimationFrame((stamp) => {
    session.frameRequest = 0;
    resources.frameRequests -= 1;
    try {
      render(session, stamp);
    } catch (error) {
      session.issue = String(error);
      void stop('Ошибка профиля.');
    }
  });
  resources.frameRequests += 1;
}

function render(session, stamp) {
  if (active !== session) return;
  if (session.holdRendering) {
    session.skippedFrames += 1;
    requestFrame(session);
    return;
  }
  const time = session.audio.currentTime - session.epoch;
  if (time >= 0) {
    if (session.lastFrame !== null) session.intervals.push(stamp - session.lastFrame);
    session.lastFrame = stamp;
    if (session.pending?.applied && time >= session.pending.transition.at + session.pending.transition.duration) {
      session.previous = session.segment;
      session.segment = session.pending.transition;
      session.pending = null;
      session.updates += 1;
      updateButton.disabled = false;
      status.value = 'Параметры обновлены. Звук и графика продолжаются.';
    }
    const segment = segmentAt(session, time);
    const { frame, graphics, baseParams } = session.sampleGraphics(segment, time);
    session.activeEnergy = baseParams.energy;
    const before = performance.now();
    const gpuMs = session.field.draw(time, frame, probePlan.graphics.seed, Number(method.value), graphics);
    session.lastGraphics.time = time;
    session.submission.push(performance.now() - before);
    if (gpuMs !== null) session.gpu.push(gpuMs);
    session.frames += 1;
    if (session.frames % 10 === 0) {
      session.analyser.getFloatTimeDomainData(session.samples);
      if (session.samples.some((value) => Number.isFinite(value) && Math.abs(value) > 0.001)) session.audibleSamples += 1;
    }
  }
  requestFrame(session);
}

function receive(session, data) {
  if (session !== active) return;
  if (data.type === 'staged' && session.pending?.transition.at === data.at) {
    if (fault?.drop) { fault = null; return; }
    const authorize = () => {
      session.ackDelay = 0;
      if (session === active && session.pending?.transition.at === data.at
        && session.audio.currentTime - session.epoch < data.at) session.node.port.postMessage({ type: 'authorize', at: data.at });
    };
    if (fault?.delay) { session.ackDelay = setTimeout(authorize, fault.delay); fault = null; }
    else authorize();
  }
  if (data.type === 'applied' && session.pending?.transition.at === data.at) session.pending.applied = true;
  if (data.type === 'expired' && session.pending?.transition.at === data.at) {
    session.pending = null;
    session.expiredUpdates += 1;
    updateButton.disabled = false;
    status.value = 'Срок обновления истёк. Прежняя траектория продолжается.';
  }
  if (data.type === 'error') {
    session.issue = data.message;
    void stop('Ошибка профиля.');
  }
  if (data.type === 'sample') {
    if (data.profile !== session.profile) session.issue = 'profile-mismatch';
    else if (data.seed !== session.seed) session.issue = 'seed-mismatch';
    else if (!Number.isFinite(data.time) || data.time < 0 || data.time <= (session.lastAudio?.time ?? -1)) {
      session.issue = 'invalid-sample-time';
    } else {
      const expected = session.expectedAudio;
      session.sampleAudio(segmentAt(session, data.time), data.time, expected);
      let delta = 0;
      for (const key in expected) delta = Math.max(delta, Math.abs(expected[key] - data.controls?.[key]));
      if (!Number.isFinite(delta)) session.issue = 'non-finite-controls';
      else if (delta > 1e-8) session.issue = 'control-mismatch';
      if (Number.isFinite(delta)) session.maxControlError = Math.max(delta, session.maxControlError);
    }
    session.audioChecks += 1;
    session.lastAudio = data;
  }
}

async function releasePreparation(attempt) {
  if (preparing !== attempt) return;
  preparing = undefined;
  const { audio, field, node } = attempt;
  if (node) { node.port.close(); node.disconnect(); resources.nodes -= 1; }
  if (field) { field.dispose(); resources.fields -= 1; }
  if (audio) {
    if (audio.state !== 'closed') await audio.close();
    resources.contexts -= 1;
  }
}

async function handleContextLoss() {
  if (lost) return;
  lost = true;
  startButton.disabled = true;
  const message = 'Контекст WebGL потерян. Перезагрузите страницу для нового запуска.';
  const attempt = preparing;
  if (attempt) await releasePreparation(attempt);
  else await stop(message);
  status.value = message;
}

function canFinishPreparation(attempt) {
  if (preparing !== attempt) return false;
  if (!attempt.field.isContextLost()) return true;
  void handleContextLoss();
  return false;
}

async function start() {
  if (lost || preparing || active) return;
  startButton.disabled = true;
  if (profileSelect) profileSelect.disabled = true;
  const profile = resolveProfileId(profileSelect?.value || 'fluid');
  const seed = probePlan.spatialSeed;
  lastReport = null;
  const attempt = {};
  preparing = attempt;
  try {
    if (!globalThis.AudioContext || !globalThis.AudioWorkletNode) throw new Error('В этом браузере недоступен AudioWorklet.');
    sizeCanvas();
    const field = attempt.field = createField(canvas);
    resources.fields += 1;
    const audio = attempt.audio = new AudioContext();
    resources.contexts += 1;
    await audio.resume();
    if (!canFinishPreparation(attempt)) return;
    if (!audio.audioWorklet) throw new Error('У аудиоконтекста нет доступа к AudioWorklet.');
    await audio.audioWorklet.addModule(oscillatorUrl);
    if (!canFinishPreparation(attempt)) return;
    const epoch = audio.currentTime + 0.1;
    const initial = initialTrajectory(seed, base);
    const node = attempt.node = new AudioWorkletNode(audio, 'profile-oscillator', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
      processorOptions: { initial, epoch, profile, seed },
    });
    resources.nodes += 1;
    const analyser = audio.createAnalyser();
    analyser.fftSize = 128;
    node.connect(analyser).connect(audio.destination);
    const session = {
      audio, field, node, analyser, epoch, profile, seed, samples: new Float32Array(analyser.fftSize),
      sampleGraphics: createGraphicsSampler(profile, seed), sampleAudio: createRichSoundSampler(profile, seed),
      expectedAudio: {}, lastGraphics: { time: null },
      segment: initial, previous: null, pending: null, frameRequest: 0, lastFrame: null, frames: 0,
      intervals: createStatistics(), submission: createStatistics(0.1, 100), gpu: createStatistics(0.1, 100),
      audibleSamples: 0, updates: 0, expiredUpdates: 0, activeEnergy: base.energy, ackDelay: 0,
      maxControlError: 0, audioChecks: 0, lastAudio: null, issue: null, holdRendering: false, skippedFrames: 0,
    };
    active = session;
    node.port.onmessage = ({ data }) => receive(session, data);
    node.onprocessorerror = () => { session.issue = 'processor-error'; void stop('Ошибка аудиопроцессора.'); };
    updateButton.disabled = false;
    stopButton.disabled = false;
    status.value = 'Звук и графика запущены.';
    requestFrame(session);
    preparing = undefined;
  } catch (error) {
    if (preparing !== attempt) return;
    await releasePreparation(attempt);
    if (lost) return;
    startButton.disabled = false;
    if (profileSelect) profileSelect.disabled = false;
    status.value = error instanceof Error ? error.message : 'Не удалось запустить прототип.';
  }
}

function update() {
  const session = active;
  if (!session || session.pending) return;
  const at = Math.max(0, session.audio.currentTime - session.epoch) + 0.35;
  const to = session.segment.to === base ? next : base;
  const transition = prepareTransition(session.segment, at, to, 0.7);
  session.pending = { transition, applied: false };
  session.node.port.postMessage({ type: 'transition', transition });
  updateButton.disabled = true;
  status.value = 'Плавное обновление параметров.';
}

async function stop(message = 'Остановлено.') {
  if (!active) return;
  const session = active;
  lastReport = report(session);
  active = undefined;
  clearTimeout(session.ackDelay);
  if (session.frameRequest) { cancelAnimationFrame(session.frameRequest); resources.frameRequests -= 1; }
  session.node.port.close();
  session.node.disconnect();
  session.analyser.disconnect();
  resources.nodes -= 1;
  session.field.dispose();
  resources.fields -= 1;
  updateButton.disabled = true;
  stopButton.disabled = true;
  await session.audio.close();
  resources.contexts -= 1;
  startButton.disabled = lost;
  if (profileSelect) profileSelect.disabled = lost;
  status.value = message;
}

async function offline() {
  if (!globalThis.OfflineAudioContext || !globalThis.AudioWorkletNode) return { available: false };
  const sampleRate = 48000;
  const audio = new OfflineAudioContext(2, 2 * sampleRate, sampleRate);
  if (!audio.audioWorklet) return { available: false, reason: 'OfflineAudioContext без AudioWorklet' };
  try {
    await audio.audioWorklet.addModule(oscillatorUrl);
  } catch (error) {
    if (error.name === 'NotSupportedError') return { available: false, reason: error.name };
    throw error;
  }
  const initial = initialTrajectory(probePlan.spatialSeed, base);
  const pending = prepareTransition(initial, 0.75, next, 0.6);
  const node = new AudioWorkletNode(audio, 'profile-oscillator', {
    numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { initial, pending, epoch: 0 },
  });
  node.connect(audio.destination);
  try {
    const rendered = await audio.startRendering();
    const channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
    const measure = (from, to) => channels.map((samples) => {
      let total = 0;
      for (let index = from; index < to; index += 1) total += samples[index] * samples[index];
      return Math.sqrt(total / (to - from));
    });
    let maxStep = 0;
    let finite = true;
    let fingerprint = 0x811c9dc5;
    for (const samples of channels) {
      const bits = new Uint32Array(samples.buffer, samples.byteOffset, samples.length);
      fingerprint = Math.imul(fingerprint ^ bits[0], 0x01000193);
      for (let index = 1; index < samples.length; index += 1) {
        maxStep = Math.max(maxStep, Math.abs(samples[index] - samples[index - 1]));
        finite &&= Number.isFinite(samples[index]);
        fingerprint = Math.imul(fingerprint ^ bits[index], 0x01000193);
      }
    }
    return { available: true, finite, maxStep, fingerprint: (fingerprint >>> 0).toString(16),
      before: measure(12000, 30000), during: measure(42000, 60000), after: measure(72000, 90000) };
  } finally {
    node.port.close();
    node.disconnect();
  }
}

startButton.addEventListener('click', start);
updateButton.addEventListener('click', update);
stopButton.addEventListener('click', () => { void stop(); });
quality.addEventListener('change', sizeCanvas);
canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  void handleContextLoss();
});
window.profileProbe = {
  report: () => report(active),
  resources: () => ({ ...resources }),
  setRenderingHeld: (held) => {
    if (active) active.holdRendering = held;
    return report(active);
  },
  resetMetrics: () => {
    if (!active) return;
    active.intervals.reset(); active.submission.reset(); active.gpu.reset();
    active.lastFrame = null;
  },
  loseContext: () => active?.field.loseContext() ?? false,
  offline,
  injectAcknowledgementFault: (settings) => { fault = settings; },
  injectWorkletFault: () => active?.node.port.postMessage({ type: 'fault' }),
  recordStream: () => {
    if (!active) throw new Error('Сначала запустите прототип.');
    const sink = active.audio.createMediaStreamDestination();
    active.node.connect(sink);
    const stream = canvas.captureStream(30);
    for (const track of sink.stream.getAudioTracks()) stream.addTrack(track);
    return stream;
  },
};
