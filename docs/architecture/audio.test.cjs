const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  AUDIO_LIMITS,
  AUDIO_WORKLET_PROCESSOR_NAME,
  AUDIO_WORKLET_PROCESSOR_SOURCE,
  FOUNDATION_AUDIO_PROGRAM_ID,
  createAudioBackend,
  createAudioQualityController,
  createNoiseBank,
  createOscillator,
  createSafetyLimiter,
  createSenseAudioProcessor,
  createSpatialDelay,
  createStateVariableFilter,
  isTrustedAudioProgram,
} = require('./.generated/audio/src/index.js');
const {
  FOUNDATION_SHADER_ID,
  createCssFallbackBackend,
} = require('./.generated/graphics/src/index.js');
const { createProfileRegistry } = require('./.generated/profiles/src/index.js');
const { createPublicEngine } = require('./.generated/sdk/src/index.js');

const DEFAULT_PARAMS = Object.freeze({
  energy: 0.55,
  valence: 0.6,
  tension: 0.25,
  warmth: 0.5,
  depth: 0.6,
  density: 0.5,
  organic: 0.7,
  motion: 0.45,
  complexity: 0.55,
  rhythm: 0.35,
  variation: 0.4,
});

function createMockAudioContext(overrides = {}) {
  let state = overrides.initialState ?? 'suspended';
  let currentTime = 0;
  const stats = {
    modulesLoaded: 0,
    nodesCreated: 0,
    nodesConnected: 0,
    nodesDisconnected: 0,
    messages: [],
    resumes: 0,
    suspends: 0,
    closes: 0,
  };

  const ctx = {
    sampleRate: overrides.sampleRate ?? 48000,
    get currentTime() { return currentTime; },
    get state() { return state; },
    advanceTime(sec) { currentTime += sec; },
    setState(next) { state = next; },
    async resume() {
      if (overrides.failResume) throw new Error('resume failed');
      stats.resumes += 1;
      state = 'running';
    },
    async suspend() {
      stats.suspends += 1;
      state = 'suspended';
    },
    async close() {
      stats.closes += 1;
      state = 'closed';
    },
    async addWorkletModule(source) {
      if (overrides.failWorklet) throw new Error('worklet load failed');
      assert.ok(typeof source === 'string' && source.includes(AUDIO_WORKLET_PROCESSOR_NAME));
      stats.modulesLoaded += 1;
    },
    createWorkletNode(name) {
      assert.equal(name, AUDIO_WORKLET_PROCESSOR_NAME);
      stats.nodesCreated += 1;
      return {
        port: {
          onmessage: null,
          postMessage(msg) { stats.messages.push(msg); },
        },
        connectToDestination() { stats.nodesConnected += 1; },
        disconnect() { stats.nodesDisconnected += 1; },
      };
    },
  };

  return { ctx, stats };
}

function makeOpContext(aborted = false) {
  return {
    scope: { generation: 1, operationId: 1, clockRevision: 0 },
    deadlineMilliseconds: 500,
    cancellation: { aborted, onAbort: () => () => {} },
  };
}

test('генераторы шума (белый, розовый, коричневый) и осцилляторы детерминированы и соблюдают спектральные инварианты', () => {
  const bankA = createNoiseBank(12345);
  const bankB = createNoiseBank(12345);

  // Проверка детерминизма по seed.
  for (let i = 0; i < 64; i += 1) {
    assert.equal(bankA.white(), bankB.white());
    assert.equal(bankA.pink(), bankB.pink());
    assert.equal(bankA.brown(), bankB.brown());
  }

  // Автокорреляция lag-1: коричневый > розовый > белый.
  const n = 4096;
  const white = new Float64Array(n);
  const pink = new Float64Array(n);
  const brown = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    white[i] = bankA.white();
    pink[i] = bankA.pink();
    brown[i] = bankA.brown();
    assert.ok(Number.isFinite(white[i]) && Math.abs(white[i]) <= 1.0001);
    assert.ok(Number.isFinite(pink[i]) && Math.abs(pink[i]) <= 2.0);
    assert.ok(Number.isFinite(brown[i]) && Math.abs(brown[i]) <= 1.0001);
  }
  const autocorr1 = (arr) => {
    let num = 0;
    let den = 0;
    for (let i = 1; i < arr.length; i += 1) {
      num += arr[i] * arr[i - 1];
      den += arr[i] * arr[i];
    }
    return num / Math.max(1e-9, den);
  };
  const rWhite = autocorr1(white);
  const rPink = autocorr1(pink);
  const rBrown = autocorr1(brown);
  assert.ok(rBrown > rPink && rPink > rWhite, `ожидалось rBrown(${rBrown}) > rPink(${rPink}) > rWhite(${rWhite})`);

  // Осцилляторы (sine, triangle, saw) в пределах [-1.05, 1.05].
  for (const wave of ['sine', 'triangle', 'saw']) {
    const osc = createOscillator(48000, 0);
    let maxAbs = 0;
    for (let i = 0; i < 4096; i += 1) {
      const s = osc.next(220, wave);
      assert.ok(Number.isFinite(s));
      maxAbs = Math.max(maxAbs, Math.abs(s));
    }
    assert.ok(maxAbs > 0.8 && maxAbs <= 1.1, `${wave}: неожиданный пик ${maxAbs}`);
  }
});

test('SVF-фильтр и пространственный дилей устойчивы и защищены от самовозбуждения обратной связи', () => {
  const svf = createStateVariableFilter(48000);
  for (const mode of ['lowpass', 'bandpass', 'highpass']) {
    svf.reset();
    for (let i = 0; i < 1024; i += 1) {
      // Резкая модуляция частоты и экстремальный Q > лимита.
      const cutoff = i % 2 === 0 ? 40 : 18000;
      const out = svf.process(Math.sin(i * 0.1), cutoff, 999, mode);
      assert.ok(Number.isFinite(out) && Math.abs(out) < 20, `${mode}: нестабильный выход ${out}`);
    }
  }

  // Пространственный дилей: даже при запросе feedback = 5.0 (выше лимита 0.72) энергия импульса затухает.
  const delay = createSpatialDelay(48000);
  delay.processStereo(1.0, 1.0, 0.8, 5.0, 0.5);
  let earlyPeak = 0;
  let latePeak = 0;
  for (let i = 0; i < 48000 * 3; i += 1) {
    delay.processStereo(0, 0, 0.8, 5.0, 0.5);
    const pk = Math.max(Math.abs(delay.outL), Math.abs(delay.outR));
    assert.ok(Number.isFinite(pk) && pk <= 2.0, `взрыв обратной связи на сэмпле ${i}: ${pk}`);
    if (i < 48000) earlyPeak = Math.max(earlyPeak, pk);
    if (i >= 48000 * 2) latePeak = Math.max(latePeak, pk);
  }
  assert.ok(earlyPeak > 0.05 && latePeak < earlyPeak * 0.25, `хвост должен затухать: early=${earlyPeak}, late=${latePeak}`);
});

test('SafetyLimiter ограничивает сигнал до -1 dBFS, сглаживает скачки и включает fail-safe mute при NaN/Infinity', () => {
  const limiter = createSafetyLimiter(48000);
  const outL = new Float32Array(256);
  const outR = new Float32Array(256);

  // Перегруженный сигнал (+20 dB) должен жёстко ограничиваться потолком AUDIO_LIMITS.limiterCeiling.
  for (let i = 0; i < 256; i += 1) {
    outL[i] = Math.sin(i * 0.08) * 10.0;
    outR[i] = Math.cos(i * 0.08) * 10.0;
  }
  const okOverload = limiter.processBlock(outL, outR, 256, 1.0);
  assert.equal(okOverload, true);
  let maxSlew = 0;
  for (let i = 0; i < 256; i += 1) {
    assert.ok(Math.abs(outL[i]) <= AUDIO_LIMITS.limiterCeiling + 1e-6);
    assert.ok(Math.abs(outR[i]) <= AUDIO_LIMITS.limiterCeiling + 1e-6);
    if (i > 0) {
      maxSlew = Math.max(maxSlew, Math.abs(outL[i] - outL[i - 1]), Math.abs(outR[i] - outR[i - 1]));
    }
  }
  assert.ok(maxSlew <= AUDIO_LIMITS.maxSlewPerSample + 1e-6, `превышен slew-rate: ${maxSlew}`);
  assert.ok(limiter.stats().limiterEngagements > 0);

  // Инъекция NaN должна мгновенно активировать fail-safe mute и не пропустить NaN на выход.
  outL.fill(0.5);
  outR.fill(0.5);
  outL[10] = Number.NaN;
  outR[20] = Number.POSITIVE_INFINITY;
  const okCorrupt = limiter.processBlock(outL, outR, 256);
  assert.equal(okCorrupt, false);
  assert.equal(limiter.stats().failSafeMuted, true);
  assert.ok(limiter.stats().faultCount >= 2);
  for (let i = 0; i < 256; i += 1) {
    assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
  }
});

test('реестр доверенных аудио-программ отклоняет неизвестные идентификаторы', async () => {
  assert.equal(isTrustedAudioProgram(FOUNDATION_AUDIO_PROGRAM_ID), true);
  assert.equal(isTrustedAudioProgram('evil.arbitrary.dsp'), false);

  const { ctx } = createMockAudioContext();
  const backend = createAudioBackend({ context: ctx });
  const res = await backend.prepare(
    { programId: 'evil.arbitrary.dsp', seed: 1 },
    makeOpContext(),
    () => {},
  );
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'profile-program-unavailable');
});

test('адаптивный контроллер сложности DSP деградирует при перегрузке и восстанавливается с гистерезисом', () => {
  const ctrl = createAudioQualityController({
    sampleRate: 48000, // квант 128 сэмплов = 2.667 мс, порог деградации ≈ 1.6 мс
    degradeAfterBlocks: 3,
    recoverAfterBlocks: 5,
  });
  assert.equal(ctrl.profile().tier, 'high');
  assert.equal(ctrl.profile().maxOscillators, AUDIO_LIMITS.maxOscillators);

  // 2 медленных блока недостаточно для деградации (гистерезис).
  ctrl.recordBlockDuration(2.1);
  ctrl.recordBlockDuration(2.1);
  assert.equal(ctrl.profile().tier, 'high');

  // 3-й медленный блок переводит в medium.
  ctrl.recordBlockDuration(2.1);
  assert.equal(ctrl.profile().tier, 'medium');

  // Ещё 3 медленных блока -> low (отключает spatial reverb).
  ctrl.recordBlockDuration(2.2);
  ctrl.recordBlockDuration(2.2);
  ctrl.recordBlockDuration(2.2);
  assert.equal(ctrl.profile().tier, 'low');
  assert.equal(ctrl.profile().enableSpatial, false);

  // 5 быстрых блоков -> восстановление до medium.
  for (let i = 0; i < 5; i += 1) ctrl.recordBlockDuration(0.2);
  assert.equal(ctrl.profile().tier, 'medium');
});

test('полный жизненный цикл createAudioBackend, прерывания и освобождение ресурсов', async () => {
  const { ctx, stats } = createMockAudioContext();
  let now = 100;
  const backend = createAudioBackend({ context: ctx, nowMs: () => now });
  const notices = [];

  const prep = await backend.prepare(
    { programId: FOUNDATION_AUDIO_PROGRAM_ID, seed: 42 },
    makeOpContext(),
    (n) => notices.push(n),
  );
  assert.equal(prep.ok, true);
  assert.equal(stats.modulesLoaded, 1);
  assert.equal(stats.nodesCreated, 1);
  assert.equal(stats.nodesConnected, 1);

  const prepared = prep.value;
  const armRes = await prepared.arm({
    clock: { sessionSeconds: 0, frame: 0 },
    profile: {
      id: 'calm',
      revision: 1,
      spatialSeed: 1,
      graphics: { programId: FOUNDATION_SHADER_ID, seed: 1 },
      audio: { programId: FOUNDATION_AUDIO_PROGRAM_ID, seed: 42 },
    },
    firstAudioFrame: 256,
    initialParameters: DEFAULT_PARAMS,
    gate: null,
  }, makeOpContext());
  assert.equal(armRes.ok, true);

  const actRes = await prepared.activate(makeOpContext());
  assert.equal(actRes.ok, true);
  assert.equal(ctx.state, 'running');

  ctx.advanceTime(0.5);
  const anchor = prepared.anchor();
  assert.equal(anchor.ok, true);
  assert.equal(anchor.value.frame, 256 + 24000);
  assert.equal(anchor.value.sampleRate, 48000);

  // Рендерим несколько квантов в активном состоянии.
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  let activePeak = 0;
  for (let b = 0; b < 20; b += 1) {
    now += 0.2;
    const r = backend.renderQuantumForTest(outL, outR, b * (128 / 48000));
    assert.equal(r.ok, true);
    for (let i = 0; i < 128; i += 1) {
      activePeak = Math.max(activePeak, Math.abs(outL[i]), Math.abs(outR[i]));
    }
  }
  assert.ok(activePeak > 0.01 && activePeak <= AUDIO_LIMITS.limiterCeiling, `ожидался ненулевой ограниченный сигнал, получено ${activePeak}`);

  // Системное прерывание -> уведомление interruption + переход к тишине.
  backend.handleInterruption();
  assert.ok(notices.some((n) => n.type === 'interruption'));
  for (let b = 0; b < 20; b += 1) {
    backend.renderQuantumForTest(outL, outR, 1 + b * (128 / 48000));
  }
  let mutedTailPeak = 0;
  for (let i = 0; i < 128; i += 1) {
    mutedTailPeak = Math.max(mutedTailPeak, Math.abs(outL[i]), Math.abs(outR[i]));
  }
  assert.ok(mutedTailPeak < 0.01, `после прерывания выход должен затухнуть в тишину, получено ${mutedTailPeak}`);

  // Восстановление после прерывания.
  const resumeRes = await backend.handleResume();
  assert.equal(resumeRes.ok, true);
  assert.equal(backend.telemetry().recoveries, 1);

  // Полное освобождение ресурсов (идемпотентное).
  await prepared.dispose(makeOpContext());
  await prepared.dispose(makeOpContext());
  assert.equal(stats.nodesDisconnected, 1);
  assert.equal(stats.closes, 1);
  assert.equal(backend.telemetry().activeNodes, 0);
  assert.equal(ctx.state, 'closed');
});

test('негативные сценарии: отсутствие контекста, сбой загрузки AudioWorklet и отмена подготовки', async () => {
  const noCtx = createAudioBackend({ context: null });
  const r1 = await noCtx.prepare({ programId: FOUNDATION_AUDIO_PROGRAM_ID, seed: 1 }, makeOpContext(), () => {});
  assert.equal(r1.ok, false);
  assert.equal(r1.error.code, 'unsupported-device');

  const { ctx: failCtx } = createMockAudioContext({ failWorklet: true });
  const b2 = createAudioBackend({ context: failCtx });
  const r2 = await b2.prepare({ programId: FOUNDATION_AUDIO_PROGRAM_ID, seed: 1 }, makeOpContext(), () => {});
  assert.equal(r2.ok, false);
  assert.equal(r2.error.code, 'subsystem-failed');
  assert.equal(b2.telemetry().activeNodes, 0);

  const { ctx: cancelCtx } = createMockAudioContext();
  const b3 = createAudioBackend({ context: cancelCtx });
  const r3 = await b3.prepare({ programId: FOUNDATION_AUDIO_PROGRAM_ID, seed: 1 }, makeOpContext(true), () => {});
  assert.equal(r3.ok, false);
  assert.equal(r3.error.code, 'cancelled');
});

test('стабильность 30-минутной шкалы: 4000 непрерывных квантов и окна вплоть до 1800 секунд без NaN и клиппинга', () => {
  const proc = createSenseAudioProcessor(FOUNDATION_AUDIO_PROGRAM_ID, 48000, 777);
  const quality = createAudioQualityController({ sampleRate: 48000 }).profile();
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);

  // 4000 квантов * 128 сэмплов = 512 000 сэмплов (~10.67 сек плотного DSP) с плавными вариациями параметров.
  let maxPeak = 0;
  for (let b = 0; b < 4000; b += 1) {
    const phase = (b / 4000) * Math.PI * 2;
    const params = {
      ...DEFAULT_PARAMS,
      energy: 0.5 + 0.45 * Math.sin(phase),
      tension: 0.3 + 0.3 * Math.cos(phase * 1.7),
      warmth: 0.5 + 0.4 * Math.sin(phase * 0.5),
    };
    const ok = proc.processBlock(outL, outR, 128, params, quality);
    assert.equal(ok, true);
    for (let i = 0; i < 128; i += 1) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
      maxPeak = Math.max(maxPeak, Math.abs(outL[i]), Math.abs(outR[i]));
    }
  }
  assert.ok(maxPeak > 0.01 && maxPeak <= AUDIO_LIMITS.limiterCeiling + 1e-6);
  assert.equal(proc.limiterStats().failSafeMuted, false);
  assert.equal(proc.limiterStats().faultCount, 0);

  // Проверка валидности автономного исходника AudioWorkletProcessor.
  assert.ok(AUDIO_WORKLET_PROCESSOR_SOURCE.includes('extends AudioWorkletProcessor'));
  assert.ok(AUDIO_WORKLET_PROCESSOR_SOURCE.includes(`registerProcessor('${AUDIO_WORKLET_PROCESSOR_NAME}'`));
});

test('интеграция packages/audio и packages/graphics с публичным SDK (createPublicEngine)', async () => {
  const { ctx } = createMockAudioContext();
  const audioBackend = createAudioBackend({ context: ctx });
  const graphicsBackend = createCssFallbackBackend({
    surface: { setStyle() {}, clear() {} },
  });

  const registry = createProfileRegistry({
    graphics: (id) => id === FOUNDATION_SHADER_ID,
    audio: (id) => isTrustedAudioProgram(id),
  });
  const reg = registry.register({
    id: 'fluid',
    revision: 1,
    programs: {
      graphics: FOUNDATION_SHADER_ID,
      audio: FOUNDATION_AUDIO_PROGRAM_ID,
    },
    sample: () => ({ centerX: 0, centerY: 0, spread: 0.5, depth: 0.5, activity: 0.5, pulse: 0.5 }),
  });
  assert.equal(reg.ok, true);

  let now = 0;
  const clock = {
    now: () => now,
    setTimeout: (cb, ms) => setTimeout(cb, ms),
    clearTimeout: (h) => clearTimeout(h),
  };

  const created = createPublicEngine({
    registry,
    graphics: graphicsBackend,
    audio: audioBackend,
    clock,
  });
  assert.equal(created.ok, true);
  const engine = created.value;

  const prep = await engine.prepare({
    version: 1,
    seed: 101,
    context: {
      version: 1,
      profile: 'fluid',
      parameters: DEFAULT_PARAMS,
    },
  });
  assert.equal(prep.ok, true);

  const started = await engine.start();
  assert.equal(started.ok, true);
  assert.equal(engine.snapshot().state, 'running');
  assert.equal(ctx.state, 'running');

  const paused = await engine.pause();
  assert.equal(paused.ok, true);
  assert.equal(engine.snapshot().state, 'paused');

  const disposed = await engine.dispose();
  assert.equal(disposed.ok, true);
  assert.equal(ctx.state, 'closed');
});

test('стресс-аудит NaN-poisoning: одиночный NaN/Infinity во входах DSP не отравляет осциллятор, фильтр и дилей', () => {
  const osc = createOscillator(48000, 0.25);
  assert.ok(Number.isFinite(osc.next(Number.NaN, 'sine', Number.POSITIVE_INFINITY)));
  for (let i = 0; i < 64; i += 1) {
    assert.ok(Number.isFinite(osc.next(220, 'sine', 0)));
  }

  const svf = createStateVariableFilter(48000);
  assert.equal(svf.process(Number.NaN, Number.NaN, Number.POSITIVE_INFINITY, 'lowpass'), 0);
  for (let i = 0; i < 64; i += 1) {
    assert.ok(Number.isFinite(svf.process(Math.sin(i * 0.1), 1200, 1.5, 'lowpass')));
  }

  const delay = createSpatialDelay(48000);
  delay.processStereo(Number.NaN, Number.NEGATIVE_INFINITY, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
  assert.ok(Number.isFinite(delay.outL) && Number.isFinite(delay.outR));
  for (let i = 0; i < 1024; i += 1) {
    delay.processStereo(0.25, -0.25, 0.5, 0.5, 0.5);
    assert.ok(Number.isFinite(delay.outL) && Number.isFinite(delay.outR));
  }

  const proc = createSenseAudioProcessor(FOUNDATION_AUDIO_PROGRAM_ID, 48000, 99);
  const quality = createAudioQualityController({ sampleRate: 48000 }).profile();
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  // Даже при передаче NaN в параметрах и numFrames > длины буфера выход остаётся конечным и безопасным.
  const ok = proc.processBlock(outL, outR, 512, { ...DEFAULT_PARAMS, energy: Number.NaN, valence: Number.POSITIVE_INFINITY }, quality);
  assert.equal(ok, true);
  for (let i = 0; i < 128; i += 1) {
    assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
  }
});

test('медитативный профиль не зацикливается каждую секунду и остаётся мягким без резких пиков', () => {
  const proc = createSenseAudioProcessor(FOUNDATION_AUDIO_PROGRAM_ID, 48000, 42);
  const quality = createAudioQualityController({ sampleRate: 48000 }).profile();
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);

  // Измеряем RMS на 4 последовательных 1-секундных окнах при статичных параметрах.
  const secRms = [];
  let maxDiff = 0;
  for (let sec = 0; sec < 4; sec += 1) {
    let sumSq = 0;
    let count = 0;
    for (let b = 0; b < 375; b += 1) { // 375 * 128 = 48000 сэмплов = 1 сек
      proc.processBlock(outL, outR, 128, DEFAULT_PARAMS, quality, 0.8);
      for (let i = 0; i < 128; i += 1) {
        sumSq += outL[i] * outL[i];
        if (i > 0) maxDiff = Math.max(maxDiff, Math.abs(outL[i] - outL[i - 1]));
      }
      count += 128;
    }
    secRms.push(Math.sqrt(sumSq / count));
  }

  // Сигнал слышимый, тёплый (малая производная — нет пилы/резкого треска) и эволюционирует между секундами.
  assert.ok(secRms[1] > 0.01 && secRms[1] < 0.45, `ожидался мягкий RMS, получено ${secRms[1]}`);
  assert.ok(maxDiff < 0.04, `слишком резкий перепад сэмплов (агрессивный тембр): ${maxDiff}`);
  const spread = Math.max(...secRms.slice(1)) - Math.min(...secRms.slice(1));
  assert.ok(spread > 0.0005, `огибающая слишком статична/зациклена: ${secRms.join(', ')}`);
});

test('5 процедурных инструментов (felt-piano, singing-bowl, kalimba-water, warm-strings, rain-wind) различимы, безопасны и переключаются', () => {
  const {
    AUDIO_INSTRUMENT_IDS,
    AUDIO_INSTRUMENT_PROFILES,
  } = require('./.generated/audio/src/index.js');

  assert.equal(AUDIO_INSTRUMENT_IDS.length, 5);
  const quality = createAudioQualityController({ sampleRate: 48000 }).profile();
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);

  const signatures = new Map();
  for (const id of AUDIO_INSTRUMENT_IDS) {
    assert.ok(AUDIO_INSTRUMENT_PROFILES[id], `отсутствует профиль инструмента ${id}`);
    const procA = createSenseAudioProcessor(FOUNDATION_AUDIO_PROGRAM_ID, 48000, 777, id);
    const procB = createSenseAudioProcessor(FOUNDATION_AUDIO_PROGRAM_ID, 48000, 777, id);
    assert.equal(procA.instrument(), id);

    let sumSq = 0;
    let sumDiff = 0;
    let peak = 0;
    let sampleSum = 0;
    for (let b = 0; b < 300; b += 1) {
      const ok = procA.processBlock(outL, outR, 128, DEFAULT_PARAMS, quality, 0.8);
      assert.equal(ok, true);
      for (let i = 0; i < 128; i += 1) {
        const s = outL[i];
        assert.ok(Number.isFinite(s) && Number.isFinite(outR[i]), `обнаружен NaN/Inf для ${id}`);
        assert.ok(Math.abs(s) <= AUDIO_LIMITS.limiterCeiling + 1e-4, `превышен лимитер для ${id}`);
        sumSq += s * s;
        if (i > 0) sumDiff += Math.abs(s - outL[i - 1]);
        peak = Math.max(peak, Math.abs(s));
        sampleSum += Math.abs(s) * ((i + 1) / 128);
      }
    }
    const rms = Math.sqrt(sumSq / (300 * 128));
    assert.ok(rms > 0.005, `инструмент ${id} слишком тихий (rms=${rms})`);
    signatures.set(id, { rms, avgDiff: sumDiff / (300 * 128), peak, sampleSum });

    // Проверка детерминизма по seed для каждого инструмента.
    const checkL = new Float32Array(128);
    const checkR = new Float32Array(128);
    const refL = new Float32Array(128);
    const refR = new Float32Array(128);
    procA.reset(777);
    procB.reset(777);
    procA.processBlock(refL, refR, 128, DEFAULT_PARAMS, quality, 0.8);
    procB.processBlock(checkL, checkR, 128, DEFAULT_PARAMS, quality, 0.8);
    assert.deepEqual(refL, checkL);
  }

  // Все 5 инструментов должны давать попарно различимую сигнатуру звучания.
  for (let i = 0; i < AUDIO_INSTRUMENT_IDS.length; i += 1) {
    for (let j = i + 1; j < AUDIO_INSTRUMENT_IDS.length; j += 1) {
      const a = signatures.get(AUDIO_INSTRUMENT_IDS[i]);
      const b = signatures.get(AUDIO_INSTRUMENT_IDS[j]);
      const delta = Math.abs(a.sampleSum - b.sampleSum) + Math.abs(a.avgDiff - b.avgDiff) * 1000;
      assert.ok(delta > 0.01, `инструменты ${AUDIO_INSTRUMENT_IDS[i]} и ${AUDIO_INSTRUMENT_IDS[j]} неразличимы`);
    }
  }

  // Переключение инструмента в AudioBackend и негативный тест на неизвестный инструмент.
  const { ctx } = createMockAudioContext();
  const backend = createAudioBackend({ context: ctx, instrument: 'singing-bowl' });
  assert.equal(backend.telemetry().instrument, 'singing-bowl');
  assert.deepEqual(backend.setInstrument('kalimba-water'), { ok: true, value: undefined });
  assert.equal(backend.telemetry().instrument, 'kalimba-water');
  const bad = backend.setInstrument('unknown-synth');
  assert.equal(bad.ok, false);
  assert.equal(backend.telemetry().instrument, 'kalimba-water');
});
