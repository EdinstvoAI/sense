const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  DEFAULT_DRIFT_THRESHOLDS,
  audioFrameToSessionSeconds,
  isOutputTimestampValid,
  measureSyncDriftMs,
  presentationSessionSeconds,
  sessionSecondsToAudioFrame,
} = require('./.generated/core/src/index.js');
const { createProfileRegistry } = require('./.generated/profiles/src/index.js');
const {
  GATE_PHASE,
  MAX_SEQUENCE_32,
  createRuntimeLifecycle,
  createSessionGate,
  createSyncCoordinator,
  createTransitionHistory,
  evaluateCoordinatorCapability,
  readGateState,
} = require('./.generated/runtime/src/index.js');

function createFakeClock() {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => nowMs,
    setTimeout(callback, delayMs) {
      const id = nextId++;
      timers.set(id, { at: nowMs + Math.max(0, delayMs), callback });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    advance(deltaMs) {
      nowMs += deltaMs;
      for (;;) {
        let earliestId = null;
        let earliest = null;
        for (const [id, entry] of timers.entries()) {
          if (entry.at <= nowMs && (!earliest || entry.at < earliest.at)) {
            earliestId = id;
            earliest = entry;
          }
        }
        if (earliestId === null) break;
        timers.delete(earliestId);
        earliest.callback();
      }
    },
  };
}

function createDeferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

function createParams(energy) {
  return Object.freeze({
    energy, valence: 0.55, tension: 0.25, warmth: 0.65, depth: 0.6,
    density: 0.5, organic: 0.55, motion: 0.45, complexity: 0.5, rhythm: 0.4, variation: 0.2,
  });
}

function createScene(energy = 0.2) {
  return {
    version: 1,
    seed: 2026,
    context: { version: 1, profile: 'fluid', parameters: createParams(energy) },
  };
}

function createRegistry() {
  const registry = createProfileRegistry({
    graphics: (id) => id === 'sync.g',
    audio: (id) => id === 'sync.a',
  });
  registry.register({
    id: 'fluid',
    revision: 1,
    programs: { graphics: 'sync.g', audio: 'sync.a' },
    sample: () => ({ centerX: 0, centerY: 0, spread: 0.5, depth: 0.5, activity: 0.5, pulse: 0.5 }),
  });
  return registry;
}

function createBackends(overrides = {}) {
  let frame = 0;
  const stats = { reportGraphics: null, reportAudio: null, lastGate: null, lastScope: null };
  const graphics = {
    async prepare(_plan, _ctx, report) {
      stats.reportGraphics = report;
      return {
        ok: true,
        value: {
          output: 'graphics',
          async arm(start, ctx) {
            stats.lastGate = start.gate;
            stats.lastScope = ctx.scope;
            return { ok: true, value: { output: 'graphics', scope: ctx.scope, firstAudioFrame: start.firstAudioFrame } };
          },
          async stageParameters(update, ctx) {
            if (overrides.onGraphicsStage) return overrides.onGraphicsStage(update, ctx);
            return { ok: true, value: { output: 'graphics', scope: ctx.scope, sequence: update.sequence, firstAudioFrame: update.firstAudioFrame } };
          },
          async pause() { return { ok: true, value: undefined }; },
          draw() { return { ok: true, value: undefined }; },
          async dispose() {},
        },
      };
    },
  };
  const audio = {
    async prepare(_plan, _ctx, report) {
      stats.reportAudio = report;
      return {
        ok: true,
        value: {
          output: 'audio',
          async activate() { return { ok: true, value: undefined }; },
          anchor() { return { ok: true, value: { frame, sampleRate: 48000, monotonicMilliseconds: 0 } }; },
          silence() {},
          async arm(start, ctx) {
            stats.lastGate = start.gate;
            stats.lastScope = ctx.scope;
            return { ok: true, value: { output: 'audio', scope: ctx.scope, firstAudioFrame: start.firstAudioFrame } };
          },
          async stageParameters(update, ctx) {
            if (overrides.onAudioStage) return overrides.onAudioStage(update, ctx);
            return { ok: true, value: { output: 'audio', scope: ctx.scope, sequence: update.sequence, firstAudioFrame: update.firstAudioFrame } };
          },
          async pause() { return { ok: true, value: undefined }; },
          async dispose() {},
        },
      };
    },
  };
  return { graphics, audio, stats, advanceFrames: (n) => { frame += n; } };
}

test('30-минутная шкала времени (1800 с): ноль накопления дрейфа при переменном FPS и компенсации задержки', () => {
  const sampleRate = 48000;
  const clock = { revision: 1, anchorFrame: 512, anchorPosition: 0, sampleRate };
  const outputLatencySec = 0.024; // 24 мс физическая задержка вывода

  // Имитируем 1800 секунд с резкими сменами FPS: 60 -> 15 -> 120 -> пропуск 5 секунд -> 60 fps.
  const checkpointsSec = [0, 0.016, 1, 10, 60, 300, 600, 605, 1200, 1799.5, 1800];
  let lastGraphicsPos = 0;

  for (const trueSessionSec of checkpointsSec) {
    const audioFrame = sessionSecondsToAudioFrame(clock, trueSessionSec);
    const audioPos = audioFrameToSessionSeconds(clock, audioFrame);
    assert.ok(Math.abs(audioPos - trueSessionSec) < 0.0001);

    // Графика считывает getOutputTimestamp() с лагом 4 мс (contextTime уже учитывает физическую задержку вывода).
    const graphicsPos = presentationSessionSeconds(clock, {
      source: 'output-timestamp',
      contextTime: 10 + trueSessionSec - 0.004,
      performanceTimeMs: 1000 + trueSessionSec * 1000 - 4,
      nowMs: 1000 + trueSessionSec * 1000,
      anchorContextTime: 10,
      outputLatencySec,
    }, lastGraphicsPos);

    assert.ok(graphicsPos >= lastGraphicsPos, 'Позиция графики должна быть монотонной внутри ревизии');
    lastGraphicsPos = graphicsPos;

    const driftMs = measureSyncDriftMs(audioPos, graphicsPos);
    assert.ok(
      driftMs <= DEFAULT_DRIFT_THRESHOLDS.targetMaxDriftMs,
      `На t=${trueSessionSec} с дрейф ${driftMs} мс превышает порог ${DEFAULT_DRIFT_THRESHOLDS.targetMaxDriftMs} мс`,
    );
  }
});

test('Ограниченная история переходов: восстановление после пропуска кадров, capacity-exceeded и освобождение', () => {
  const history = createTransitionHistory(3);
  history.initialize(createParams(0.1), 0);
  assert.equal(history.size(), 1);

  // Записываем два последовательных перехода (sequence 1 и 2) — заполняем capacity=3.
  assert.deepEqual(
    history.recordApplied(1, { at: 10, duration: 1, from: createParams(0.1), to: createParams(0.5) }),
    { ok: true, value: undefined },
  );
  assert.deepEqual(
    history.recordApplied(2, { at: 12, duration: 1, from: createParams(0.5), to: createParams(0.9) }),
    { ok: true, value: undefined },
  );
  assert.equal(history.size(), 3);

  // Превышение лимита истории возвращает capacity-exceeded.
  assert.deepEqual(
    history.recordApplied(3, { at: 15, duration: 1, from: createParams(0.9), to: createParams(0.3) }),
    { ok: false, error: { code: 'capacity-exceeded' } },
  );

  // Подтверждение только одного адаптера не освобождает записи.
  assert.equal(history.acknowledgeConsumed('audio', 2), 0);
  assert.equal(history.size(), 3);

  // Подтверждение второго адаптера до sequence 1 освобождает запись 0.
  assert.equal(history.acknowledgeConsumed('graphics', 1), 1);
  assert.equal(history.size(), 2);

  // Теперь можно записать sequence 3; проверяем идентичное восстановление траектории после пропуска кадров.
  assert.deepEqual(
    history.recordApplied(3, { at: 15, duration: 1, from: createParams(0.9), to: createParams(0.3) }),
    { ok: true, value: undefined },
  );
  const audioSample = {};
  const graphicsSample = {};
  assert.equal(history.sampleAt(12.5, audioSample), true);
  assert.equal(history.sampleAt(12.5, graphicsSample), true);
  assert.deepEqual(audioSample, graphicsSample);
  assert.ok(Math.abs(audioSample.energy - 0.7) < 1e-12); // smoothstep(0.5, 0.9, 0.5) === 0.7

  history.clear();
  assert.equal(history.size(), 0);
});

test('Оба порядка гонки stop/update в реальном Runtime (64-бит и 32-бит координатор)', async () => {
  for (const mode of ['biguint64', 'uint32']) {
    // Порядок 1: stop выигрывает раньше applyCandidate -> кандидат отменяется, в историю не попадает.
    const clock1 = createFakeClock();
    const backends1 = createBackends();
    const reached1 = createDeferred();
    const gateDecision1 = createDeferred();
    let capturedCoord1 = null;

    const runtime1 = createRuntimeLifecycle({
      registry: createRegistry(),
      graphics: backends1.graphics,
      audio: backends1.audio,
      clock: clock1,
      createGate: () => createSessionGate(mode),
      awaitUpdateDecision(coord) {
        capturedCoord1 = coord;
        reached1.resolve();
        return gateDecision1.promise;
      },
    });

    await runtime1.prepare(createScene(0.2));
    await runtime1.start();
    const updatePromise1 = runtime1.updateParameters(createParams(0.8));
    await reached1.promise;

    assert.equal(capturedCoord1.read().candidateAuthorized, true);
    const stopRes1 = await runtime1.stop();
    assert.deepEqual(stopRes1, { ok: true, value: undefined });
    assert.equal(capturedCoord1.read().phase, GATE_PHASE.interrupted);
    assert.equal(capturedCoord1.read().candidate, 0);
    assert.equal(capturedCoord1.applyCandidate(1), false);

    gateDecision1.resolve();
    assert.deepEqual(await updatePromise1, { ok: false, error: { code: 'cancelled' } });
    assert.equal(runtime1.transitionHistorySize(), 0);

    // Порядок 2: applyCandidate выигрывает раньше stop -> stop сохраняет applied=1 и закрывает фазу.
    const clock2 = createFakeClock();
    const backends2 = createBackends();
    const reached2 = createDeferred();
    const gateDecision2 = createDeferred();
    let capturedCoord2 = null;

    const runtime2 = createRuntimeLifecycle({
      registry: createRegistry(),
      graphics: backends2.graphics,
      audio: backends2.audio,
      clock: clock2,
      createGate: () => createSessionGate(mode),
      awaitUpdateDecision(coord) {
        capturedCoord2 = coord;
        reached2.resolve();
        return gateDecision2.promise;
      },
    });

    await runtime2.prepare(createScene(0.2));
    await runtime2.start();
    const updatePromise2 = runtime2.updateParameters(createParams(0.8));
    await reached2.promise;

    assert.equal(capturedCoord2.applyCandidate(1), true);
    const stopRes2 = await runtime2.stop();
    assert.deepEqual(stopRes2, { ok: true, value: undefined });
    assert.equal(capturedCoord2.read().phase, GATE_PHASE.interrupted);
    assert.equal(capturedCoord2.read().applied, 1);

    gateDecision2.resolve();
    assert.deepEqual(await updatePromise2, { ok: false, error: { code: 'cancelled' } });
  }
});

test('Переносимый координатор: диагностика возможностей, лимит 16383 в 32-бит и освобождение истории через notice', async () => {
  const cap = evaluateCoordinatorCapability();
  assert.ok(cap.mode === 'biguint64' || cap.mode === 'uint32');
  assert.ok(cap.maxSequence >= MAX_SEQUENCE_32);

  const coord32 = createSyncCoordinator('uint32');
  assert.notEqual(coord32, null);
  assert.equal(coord32.authorize(), true);
  assert.equal(coord32.start(), true);
  assert.deepEqual(coord32.stageCandidate(MAX_SEQUENCE_32 + 1), { ok: false, error: { code: 'capacity-exceeded' } });
  assert.deepEqual(coord32.stageCandidate(MAX_SEQUENCE_32), { ok: true, value: undefined });

  // Проверка Runtime: последовательные обновления, отменённый кандидат и очистка через parameters-recorded.
  const clock = createFakeClock();
  let rejectSecond = true;
  const backends = createBackends({
    onGraphicsStage(update, ctx) {
      if (rejectSecond && update.sequence === 2) {
        rejectSecond = false;
        return { ok: false, error: { code: 'update-timeout' } };
      }
      return { ok: true, value: { output: 'graphics', scope: ctx.scope, sequence: update.sequence, firstAudioFrame: update.firstAudioFrame } };
    },
  });

  const runtime = createRuntimeLifecycle({
    registry: createRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    transitionHistoryCapacity: 3,
    createGate: () => createSessionGate('uint32'),
  });

  await runtime.prepare(createScene(0.2));
  await runtime.start();
  backends.advanceFrames(48000);
  assert.deepEqual(await runtime.updateParameters(createParams(0.5)), { ok: true, value: undefined });
  assert.equal(runtime.transitionHistorySize(), 2);

  // Отменённый кандидат (sequence 2) не занимает место в истории.
  backends.advanceFrames(48000);
  assert.deepEqual(await runtime.updateParameters(createParams(0.9)), { ok: false, error: { code: 'update-timeout' } });
  assert.equal(runtime.transitionHistorySize(), 2);

  // Успешный sequence 3 занимает 3-й слот; освобождаем через parameters-recorded обоих выходов.
  backends.advanceFrames(48000);
  assert.deepEqual(await runtime.updateParameters(createParams(0.8)), { ok: true, value: undefined });
  assert.equal(runtime.transitionHistorySize(), 3);

  backends.stats.reportAudio({ output: 'audio', scope: backends.stats.lastScope, type: 'parameters-recorded', sequence: 3 });
  assert.equal(runtime.transitionHistorySize(), 3);
  backends.stats.reportGraphics({ output: 'graphics', scope: backends.stats.lastScope, type: 'parameters-recorded', sequence: 3 });
  assert.equal(runtime.transitionHistorySize(), 1);
  assert.equal(readGateState(backends.stats.lastGate).applied, 3);
});

test('Регрессии ревью #6: нет двойной компенсации outputLatency, update после pause/resume, валидация at и гонка таймаута', async () => {
  // 1. Нет двойной компенсации outputLatency в режиме output-timestamp vs fallback current-time.
  const clockMeta = { revision: 1, anchorFrame: 0, anchorPosition: 0, sampleRate: 48000 };
  const fromTimestamp = presentationSessionSeconds(clockMeta, {
    source: 'output-timestamp',
    contextTime: 5.0,
    performanceTimeMs: 1000,
    nowMs: 1000,
    anchorContextTime: 0,
    outputLatencySec: 0.03,
  }, 0);
  assert.equal(fromTimestamp, 5.0);

  const fromCurrentTime = presentationSessionSeconds(clockMeta, {
    source: 'current-time',
    contextTime: 5.03,
    performanceTimeMs: 1000,
    nowMs: 1000,
    anchorContextTime: 0,
    outputLatencySec: 0.03,
  }, 0);
  assert.ok(Math.abs(fromCurrentTime - 5.0) < 1e-12);

  // 2. TransitionHistory отклоняет немонотонный at и отрицательную/неконечную duration.
  const hist = createTransitionHistory(4);
  hist.initialize(createParams(0.2), 10);
  assert.equal(hist.recordApplied(1, { at: 9.5, duration: 0.5, from: createParams(0.2), to: createParams(0.6) }).ok, false);
  assert.equal(hist.recordApplied(1, { at: 10.5, duration: -1, from: createParams(0.2), to: createParams(0.6) }).ok, false);
  assert.equal(hist.recordApplied(1, { at: Number.NaN, duration: 0.5, from: createParams(0.2), to: createParams(0.6) }).ok, false);

  // 3. Обновление параметров после pause -> resume (новая ревизия с sequence=1) работает и сохраняет траекторию.
  const clock = createFakeClock();
  const stagedUpdates = [];
  const backends = createBackends({
    onGraphicsStage(update, ctx) {
      stagedUpdates.push(update);
      return { ok: true, value: { output: 'graphics', scope: ctx.scope, sequence: update.sequence, firstAudioFrame: update.firstAudioFrame } };
    },
  });
  const runtime = createRuntimeLifecycle({
    registry: createRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
  });
  await runtime.prepare(createScene(0.2));
  await runtime.start();
  backends.advanceFrames(48000); // ~1 с
  assert.deepEqual(await runtime.updateParameters(createParams(0.8)), { ok: true, value: undefined });
  // transition.at должен учитывать leadFrames (512 / 48000), т.е. совпадать с firstAudioFrame.
  const firstAt = stagedUpdates[0].transition.at;
  assert.ok(firstAt > 0.99, `transition.at должен соответствовать firstAudioFrame, получено ${firstAt}`);

  // Пауза в середине перехода и возобновление.
  backends.advanceFrames(16800); // +0.35 с (половина duration 0.7 с)
  assert.deepEqual(await runtime.pause(), { ok: true, value: undefined });
  assert.deepEqual(await runtime.resume(), { ok: true, value: undefined });
  // В новой ревизии sequence снова 1, и updateParameters должен пройти без invalid-state.
  assert.deepEqual(await runtime.updateParameters(createParams(0.3)), { ok: true, value: undefined });
  assert.equal(runtime.transitionHistorySize(), 2);

  // 4. Гонка таймаута awaitUpdateDecision: AudioWorklet успел применить кандидата до истечения дедлайна.
  const clockRace = createFakeClock();
  const backendsRace = createBackends();
  const neverResolve = createDeferred();
  const runtimeRace = createRuntimeLifecycle({
    registry: createRegistry(),
    graphics: backendsRace.graphics,
    audio: backendsRace.audio,
    clock: clockRace,
    timeouts: { updateMs: 100 },
    awaitUpdateDecision(coord, seq) {
      coord.applyCandidate(seq); // AudioWorklet уже применил кандидата
      return neverResolve.promise;
    },
  });
  await runtimeRace.prepare(createScene(0.2));
  await runtimeRace.start();
  const racePromise = runtimeRace.updateParameters(createParams(0.75));
  await new Promise((r) => setImmediate(r));
  clockRace.advance(100);
  // Runtime должен синхронизировать историю с фактически применённым в звуке переходом.
  assert.deepEqual(await racePromise, { ok: true, value: undefined });
  assert.equal(runtimeRace.transitionHistorySize(), 2);
});

test('Регрессии синхронизации: нулевой getOutputTimestamp (0,0), два update в одном аудиокванте и скачок Bluetooth latency', async () => {
  const clockMeta = { revision: 1, anchorFrame: 512, anchorPosition: 0, sampleRate: 48000 };

  // 1. В Safari/Chrome сразу после resume() getOutputTimestamp возвращает { contextTime: 0, performanceTime: 0 }.
  // Графика НЕ должна прыгать вперёд на +250 мс.
  const zeroSample = {
    source: 'output-timestamp',
    contextTime: 0,
    performanceTimeMs: 0,
    nowMs: 50000,
    anchorContextTime: 0,
  };
  assert.equal(isOutputTimestampValid(zeroSample), false);
  assert.equal(presentationSessionSeconds(clockMeta, zeroSample, 0), 0);

  // 2. Скачок outputLatency (подключение Bluetooth-наушников: 12 мс -> 180 мс) не откатывает графику назад.
  const posBeforeBt = presentationSessionSeconds(clockMeta, {
    source: 'current-time',
    contextTime: 10.012,
    performanceTimeMs: 5000,
    nowMs: 5000,
    anchorContextTime: 0,
    outputLatencySec: 0.012,
  }, 0);
  assert.ok(Math.abs(posBeforeBt - 10.0) < 1e-9);

  const posAfterBt = presentationSessionSeconds(clockMeta, {
    source: 'current-time',
    contextTime: 10.020,
    performanceTimeMs: 5008,
    nowMs: 5008,
    anchorContextTime: 0,
    outputLatencySec: 0.180,
  }, posBeforeBt);
  assert.equal(posAfterBt, posBeforeBt, 'При росте outputLatency позиция не должна откатываться назад');

  // Аномально огромный outputLatencySec (например, 999 с) клампится до 1 с.
  const posClamped = presentationSessionSeconds(clockMeta, {
    source: 'current-time',
    contextTime: 15.0,
    performanceTimeMs: 10000,
    nowMs: 10000,
    anchorContextTime: 0,
    outputLatencySec: 999,
  }, 0);
  assert.equal(posClamped, 14.0);

  // 3. Два быстрых updateParameters в одном 128-сэмпловом аудиокванте получают строго возрастающие firstAudioFrame.
  const clock = createFakeClock();
  const frames = [];
  const backends = createBackends({
    onGraphicsStage(update, ctx) {
      frames.push(update.firstAudioFrame);
      return { ok: true, value: { output: 'graphics', scope: ctx.scope, sequence: update.sequence, firstAudioFrame: update.firstAudioFrame } };
    },
  });
  const runtime = createRuntimeLifecycle({
    registry: createRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
  });
  await runtime.prepare(createScene(0.2));
  await runtime.start();
  // Не продвигаем frame между двумя вызовами updateParameters (один и тот же аудиоквант!).
  assert.deepEqual(await runtime.updateParameters(createParams(0.5)), { ok: true, value: undefined });
  assert.deepEqual(await runtime.updateParameters(createParams(0.9)), { ok: true, value: undefined });
  assert.equal(frames.length, 2);
  assert.ok(frames[1] > frames[0], `Второй firstAudioFrame (${frames[1]}) должен быть строго больше первого (${frames[0]})`);
});
