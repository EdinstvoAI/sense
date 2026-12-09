const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  ALLOWED_COMMANDS_BY_STATE,
  ENGINE_STATES,
  canRunCommandInState,
  canTransitionState,
} = require('./.generated/core/src/index.js');
const { createProfileRegistry } = require('./.generated/profiles/src/index.js');
const {
  GATE_PHASE,
  MAX_SEQUENCE_32,
  MAX_SEQUENCE_64,
  closeGate,
  createEventBus,
  createRuntimeLifecycle,
  createSessionGate,
  decodeGateWord,
  decodeGateWord32,
  encodeGateWord,
  encodeGateWord32,
  readGateState,
  tryApplyCandidate,
  tryAuthorizeCandidate,
  tryAuthorizeGate,
  tryCancelCandidate,
  tryStageCandidate,
  tryStartGate,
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
    clearTimeout(id) {
      timers.delete(id);
    },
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
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createValidScene(seed = 13605) {
  return {
    version: 1,
    seed,
    context: {
      version: 1,
      profile: 'fluid',
      parameters: {
        energy: 0.4, valence: 0.6, tension: 0.2, warmth: 0.7, depth: 0.65,
        density: 0.5, organic: 0.6, motion: 0.45, complexity: 0.5, rhythm: 0.4, variation: 0.3,
      },
    },
  };
}

function createTestRegistry() {
  const registry = createProfileRegistry({
    graphics: (id) => id === 'test.graphics',
    audio: (id) => id === 'test.audio',
  });
  const res = registry.register({
    id: 'fluid',
    revision: 1,
    programs: { graphics: 'test.graphics', audio: 'test.audio' },
    sample: () => ({ centerX: 0, centerY: 0, spread: 0.5, depth: 0.5, activity: 0.5, pulse: 0.5 }),
  });
  assert.equal(res.ok, true);
  return registry;
}

function createFakeBackends(overrides = {}) {
  let audioFrame = 0;
  const stats = {
    graphicsPrepareCalls: 0,
    audioPrepareCalls: 0,
    graphicsDisposeCalls: 0,
    audioDisposeCalls: 0,
    silenceCalls: 0,
    lastReportGraphics: null,
    lastReportAudio: null,
    lastGate: null,
    lastStartScope: null,
  };

  const makeGraphicsOutput = () => ({
    output: 'graphics',
    async arm(start, ctx) {
      stats.lastGate = start.gate;
      stats.lastStartScope = ctx.scope;
      if (overrides.onGraphicsArm) return overrides.onGraphicsArm(start, ctx);
      return { ok: true, value: { output: 'graphics', scope: ctx.scope, firstAudioFrame: start.firstAudioFrame } };
    },
    async stageParameters(update, ctx) {
      return { ok: true, value: { output: 'graphics', scope: ctx.scope, sequence: update.sequence, firstAudioFrame: update.firstAudioFrame } };
    },
    async pause() {
      return { ok: true, value: undefined };
    },
    draw() {
      return { ok: true, value: undefined };
    },
    async dispose(ctx) {
      stats.graphicsDisposeCalls += 1;
      if (overrides.onGraphicsDispose) return overrides.onGraphicsDispose(ctx);
    },
  });

  const makeAudioOutput = () => ({
    output: 'audio',
    async activate() {
      return { ok: true, value: undefined };
    },
    anchor() {
      return { ok: true, value: { frame: audioFrame, sampleRate: 48000, monotonicMilliseconds: 0 } };
    },
    silence() {
      stats.silenceCalls += 1;
    },
    async arm(start, ctx) {
      stats.lastGate = start.gate;
      stats.lastStartScope = ctx.scope;
      if (overrides.onAudioArm) return overrides.onAudioArm(start, ctx);
      return { ok: true, value: { output: 'audio', scope: ctx.scope, firstAudioFrame: start.firstAudioFrame } };
    },
    async stageParameters(update, ctx) {
      return { ok: true, value: { output: 'audio', scope: ctx.scope, sequence: update.sequence, firstAudioFrame: update.firstAudioFrame } };
    },
    async pause() {
      return { ok: true, value: undefined };
    },
    async dispose(ctx) {
      stats.audioDisposeCalls += 1;
      if (overrides.onAudioDispose) return overrides.onAudioDispose(ctx);
    },
  });

  const graphics = {
    async prepare(plan, ctx, report) {
      stats.graphicsPrepareCalls += 1;
      stats.lastReportGraphics = report;
      if (overrides.onGraphicsPrepare) return overrides.onGraphicsPrepare(plan, ctx, report, makeGraphicsOutput);
      return { ok: true, value: makeGraphicsOutput() };
    },
  };

  const audio = {
    async prepare(plan, ctx, report) {
      stats.audioPrepareCalls += 1;
      stats.lastReportAudio = report;
      if (overrides.onAudioPrepare) return overrides.onAudioPrepare(plan, ctx, report, makeAudioOutput);
      return { ok: true, value: makeAudioOutput() };
    },
  };

  return {
    graphics,
    audio,
    stats,
    advanceAudioFrames(delta) {
      audioFrame += delta;
    },
  };
}

test('Таблица конечного автомата покрывает все 10 состояний и запрещает переходы из disposed', () => {
  assert.equal(ENGINE_STATES.length, 10);
  for (const state of ENGINE_STATES) {
    assert.ok(Array.isArray(ALLOWED_COMMANDS_BY_STATE[state]));
    assert.equal(canTransitionState('disposed', state), false);
    assert.equal(canRunCommandInState(state, 'dispose'), true);
  }
  assert.equal(canRunCommandInState('idle', 'start'), false);
  assert.equal(canRunCommandInState('ready', 'start'), true);
  assert.equal(canRunCommandInState('running', 'pause'), true);
  assert.equal(canRunCommandInState('paused', 'resume'), true);
  assert.equal(canRunCommandInState('interrupted', 'resume'), true);
  assert.equal(canRunCommandInState('disposed', 'prepare'), false);
});

test('Полный жизненный цикл: prepare → start → pause → resume → stop → повторный запуск → dispose', async () => {
  const clock = createFakeClock();
  const backends = createFakeBackends();
  const runtime = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
  });

  const states = [];
  runtime.subscribe((event) => {
    if (event.type === 'state') states.push(event.snapshot.state);
  });

  assert.equal(runtime.snapshot().state, 'idle');
  assert.equal((await runtime.start()).ok, false);

  assert.deepEqual(await runtime.prepare(createValidScene()), { ok: true, value: undefined });
  assert.equal(runtime.snapshot().state, 'ready');
  assert.ok(Object.isFrozen(runtime.snapshot()));

  assert.deepEqual(await runtime.start(), { ok: true, value: undefined });
  assert.equal(runtime.snapshot().state, 'running');

  // Продвигаем аудиочасы на 2 секунды (96000 кадров + 512 leadFrames).
  backends.advanceAudioFrames(512 + 96000);
  assert.deepEqual(await runtime.pause(), { ok: true, value: undefined });
  assert.equal(runtime.snapshot().state, 'paused');
  assert.equal(runtime.snapshot().position, 2);

  // Возобновление сохраняет позицию сессии.
  assert.deepEqual(await runtime.resume(), { ok: true, value: undefined });
  assert.equal(runtime.snapshot().state, 'running');
  assert.equal(runtime.snapshot().position, 2);

  // Stop освобождает ресурсы, сбрасывает позицию, но сохраняет сцену для повторной подготовки.
  assert.deepEqual(await runtime.stop(), { ok: true, value: undefined });
  assert.equal(runtime.snapshot().state, 'stopped');
  assert.equal(runtime.snapshot().position, 0);
  assert.notEqual(runtime.snapshot().scene, null);
  assert.equal(backends.stats.graphicsDisposeCalls, 1);
  assert.equal(backends.stats.audioDisposeCalls, 1);

  // Повторный запуск сохранённой сцены без повторной передачи входа.
  assert.deepEqual(await runtime.prepare(), { ok: true, value: undefined });
  assert.deepEqual(await runtime.start(), { ok: true, value: undefined });
  assert.equal(runtime.snapshot().state, 'running');

  // Dispose идемпотентен: два конкурентных вызова не освобождают ресурсы дважды.
  const [d1, d2] = await Promise.all([runtime.dispose(), runtime.dispose()]);
  assert.deepEqual(d1, { ok: true, value: undefined });
  assert.deepEqual(d2, { ok: true, value: undefined });
  assert.equal(runtime.snapshot().state, 'disposed');
  assert.equal(backends.stats.graphicsDisposeCalls, 2);
  assert.equal(backends.stats.audioDisposeCalls, 2);
  assert.deepEqual(await runtime.dispose(), { ok: true, value: undefined });
  assert.equal((await runtime.prepare(createValidScene())).ok, false);
  assert.deepEqual(states, [
    'preparing', 'ready', 'running', 'paused', 'running',
    'stopping', 'stopped', 'preparing', 'ready', 'running', 'disposed',
  ]);
});

test('Отказ при недоступной общей памяти не выделяет ресурсы выходов', async () => {
  const clock = createFakeClock();
  const backends = createFakeBackends();
  const runtime = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    createGate: () => null,
  });

  const result = await runtime.prepare(createValidScene());
  assert.deepEqual(result, {
    ok: false,
    error: { code: 'unsupported-device', reason: 'shared-memory-unavailable' },
  });
  assert.equal(runtime.snapshot().state, 'idle');
  assert.equal(backends.stats.graphicsPrepareCalls, 0);
  assert.equal(backends.stats.audioPrepareCalls, 0);
});

test('Гонка start/stop: отмена до started закрывает ячейку как cancelled и запрещает поздний старт', async () => {
  const clock = createFakeClock();
  const backends = createFakeBackends();
  const decisionReached = createDeferred();
  const decisionGate = createDeferred();
  let capturedGate = null;

  const runtime = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    awaitStartDecision(gate) {
      capturedGate = gate;
      decisionReached.resolve();
      return decisionGate.promise;
    },
  });

  await runtime.prepare(createValidScene());
  const startPromise = runtime.start();
  await decisionReached.promise;

  assert.notEqual(capturedGate, null);
  assert.equal(readGateState(capturedGate).phase, GATE_PHASE.authorized);

  // Stop приходит до перехода authorized -> started.
  const stopResult = await runtime.stop();
  assert.deepEqual(stopResult, { ok: true, value: undefined });
  assert.equal(readGateState(capturedGate).phase, GATE_PHASE.cancelled);
  // Поздняя попытка AudioWorklet запустить отменённую ревизию не проходит.
  assert.equal(tryStartGate(capturedGate), false);

  decisionGate.resolve();
  const startResult = await startPromise;
  assert.deepEqual(startResult, { ok: false, error: { code: 'cancelled' } });
  assert.equal(runtime.snapshot().state, 'stopped');
});

test('Гонка start/stop: отмена после started переводит ячейку в interrupted и освобождает оба выхода', async () => {
  const clock = createFakeClock();
  const backends = createFakeBackends();
  const decisionReached = createDeferred();
  const decisionGate = createDeferred();
  let capturedGate = null;

  const runtime = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    awaitStartDecision(gate) {
      capturedGate = gate;
      decisionReached.resolve();
      return decisionGate.promise;
    },
  });

  await runtime.prepare(createValidScene());
  const startPromise = runtime.start();
  await decisionReached.promise;

  // AudioWorklet успел перевести authorized -> started.
  assert.equal(tryStartGate(capturedGate), true);
  assert.equal(readGateState(capturedGate).phase, GATE_PHASE.started);

  // Stop переводит started -> interrupted и закрывает оба выхода.
  const stopResult = await runtime.stop();
  assert.deepEqual(stopResult, { ok: true, value: undefined });
  assert.equal(readGateState(capturedGate).phase, GATE_PHASE.interrupted);
  assert.ok(backends.stats.silenceCalls >= 1);
  assert.equal(backends.stats.graphicsDisposeCalls, 1);
  assert.equal(backends.stats.audioDisposeCalls, 1);

  decisionGate.resolve();
  const startResult = await startPromise;
  assert.deepEqual(startResult, { ok: false, error: { code: 'cancelled' } });
  assert.equal(runtime.snapshot().state, 'stopped');
});

test('Отмена зависшего prepare вне очереди освобождает поздний ресурс ровно один раз', async () => {
  const clock = createFakeClock();
  const stuckGraphics = createDeferred();
  let lateDisposed = 0;

  const backends = createFakeBackends({
    onGraphicsPrepare() {
      return stuckGraphics.promise;
    },
  });

  const runtime = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
  });

  const preparePromise = runtime.prepare(createValidScene());
  // Повторный конкурентный prepare отклоняется сразу.
  assert.deepEqual(await runtime.prepare(createValidScene()), { ok: false, error: { code: 'invalid-state' } });

  const stopPromise = runtime.stop();
  const [prepareRes, stopRes] = await Promise.all([preparePromise, stopPromise]);
  assert.deepEqual(prepareRes, { ok: false, error: { code: 'cancelled' } });
  assert.deepEqual(stopRes, { ok: true, value: undefined });
  assert.equal(runtime.snapshot().state, 'stopped');

  // Зависший адаптер внезапно завершается успехом позже — ресурс освобождается ровно 1 раз.
  stuckGraphics.resolve({
    ok: true,
    value: {
      output: 'graphics',
      async arm() { return { ok: false, error: { code: 'cancelled' } }; },
      async stageParameters() { return { ok: false, error: { code: 'cancelled' } }; },
      async pause() { return { ok: true, value: undefined }; },
      draw() { return { ok: true, value: undefined }; },
      async dispose() { lateDisposed += 1; },
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lateDisposed, 1);
  assert.equal(runtime.snapshot().state, 'stopped');
});

test('Дедлайны: таймаут stop переводит в failed, таймаут dispose оставляет disposed', async () => {
  const clock = createFakeClock();
  const neverDispose = createDeferred();
  const backends = createFakeBackends({
    onGraphicsDispose: () => neverDispose.promise,
  });

  const runtime = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    timeouts: { stopMs: 250, disposeMs: 300 },
  });

  await runtime.prepare(createValidScene());
  const stopPromise = runtime.stop();
  clock.advance(250);
  const stopRes = await stopPromise;
  assert.deepEqual(stopRes, { ok: false, error: { code: 'operation-timeout', operation: 'stop' } });
  assert.equal(runtime.snapshot().state, 'failed');

  // Новая подготовка и зависший dispose.
  const runtime2 = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    timeouts: { disposeMs: 300 },
  });
  await runtime2.prepare(createValidScene());
  const disposePromise = runtime2.dispose();
  clock.advance(300);
  const disposeRes = await disposePromise;
  assert.deepEqual(disposeRes, { ok: false, error: { code: 'operation-timeout', operation: 'dispose' } });
  assert.equal(runtime2.snapshot().state, 'disposed');
});

test('Системные прерывания (graphics, audio, host) переводят в interrupted и игнорируют устаревшее поколение', async () => {
  const clock = createFakeClock();
  const backends = createFakeBackends();
  const runtime = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
  });

  const events = [];
  runtime.subscribe((event) => events.push(event));

  await runtime.prepare(createValidScene());
  await runtime.start();
  const oldScope = backends.stats.lastStartScope;
  const oldGate = backends.stats.lastGate;

  // Системное прерывание хоста (например, блокировка экрана iOS/Safari).
  runtime.handleHostInterruption('host');
  assert.equal(runtime.snapshot().state, 'interrupted');
  assert.equal(readGateState(oldGate).phase, GATE_PHASE.interrupted);
  assert.equal(events.some((e) => e.type === 'interruption' && e.source === 'host'), true);

  // Восстановление через resume создаёт новую ревизию.
  assert.deepEqual(await runtime.resume(), { ok: true, value: undefined });
  assert.equal(runtime.snapshot().state, 'running');

  // Устаревшее уведомление прежней ревизии игнорируется и не прерывает новую сессию.
  backends.stats.lastReportGraphics({ output: 'graphics', scope: oldScope, type: 'interruption' });
  assert.equal(runtime.snapshot().state, 'running');
});

test('События: изоляция исключений, строгий FIFO-порядок, безопасный повторный вход и лимит рекурсии', async () => {
  const listenerErrors = [];
  let recursionHit = 0;
  const bus = createEventBus({
    maxChainDepth: 4,
    onListenerError: (err) => listenerErrors.push(err),
    onRecursionLimit: () => { recursionHit += 1; },
  });

  const log = [];
  bus.subscribe(() => {
    log.push('A-throw');
    throw new Error('Ошибка подписчика');
  });
  let unsubC = () => {};
  bus.subscribe((value) => {
    log.push(`B:${value}`);
    if (value === 1) {
      unsubC();
      bus.emit(2);
    }
  });
  unsubC = bus.subscribe((value) => {
    log.push(`C:${value}`);
  });

  bus.emit(1);
  // Исключение в A не сломало B, C отписан до получения 1, и событие 2 доставлено строго после 1 (FIFO).
  assert.equal(listenerErrors.length, 2);
  assert.deepEqual(log, ['A-throw', 'B:1', 'A-throw', 'B:2']);

  // Проверка ограничения бесконечной рекурсии.
  const recursiveBus = createEventBus({
    maxChainDepth: 3,
    onRecursionLimit: () => { recursionHit += 1; },
  });
  let count = 0;
  recursiveBus.subscribe((n) => {
    count += 1;
    recursiveBus.emit(n + 1);
  });
  recursiveBus.emit(0);
  assert.equal(count, 3);
  assert.ok(recursionHit >= 1);
});

test('Безопасный повторный вход в Runtime из callback подписчика и несовпадение ACK при start', async () => {
  const clock = createFakeClock();
  const backends = createFakeBackends();
  const runtime = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
  });

  const seenStates = [];
  let stopPromise = null;
  runtime.subscribe((event) => {
    if (event.type !== 'state') return;
    seenStates.push(event.snapshot.state);
    if (event.snapshot.state === 'running' && !stopPromise) {
      // Повторный вход в Runtime прямо из обработчика события.
      assert.equal(runtime.snapshot().state, 'running');
      stopPromise = runtime.stop();
    }
  });

  await runtime.prepare(createValidScene());
  await runtime.start();
  assert.notEqual(stopPromise, null);
  assert.deepEqual(await stopPromise, { ok: true, value: undefined });
  assert.deepEqual(seenStates, ['preparing', 'ready', 'running', 'stopping', 'stopped']);

  // Негативный сценарий: графика возвращает ACK с неверным firstAudioFrame -> оба выхода закрываются.
  const badBackends = createFakeBackends({
    onGraphicsArm: (start, ctx) => ({
      ok: true,
      value: { output: 'graphics', scope: ctx.scope, firstAudioFrame: start.firstAudioFrame + 1 },
    }),
  });
  const runtimeBad = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: badBackends.graphics,
    audio: badBackends.audio,
    clock,
  });
  await runtimeBad.prepare(createValidScene());
  const badStart = await runtimeBad.start();
  assert.deepEqual(badStart, { ok: false, error: { code: 'startup-timeout' } });
  assert.equal(readGateState(badBackends.stats.lastGate).phase, GATE_PHASE.cancelled);
  assert.equal(runtimeBad.snapshot().state, 'ready');
});

test('32-битный lock-free SessionGate даёт те же атомарные гарантии и работает в Runtime', async () => {
  const gate32 = createSessionGate('uint32');
  assert.notEqual(gate32, null);
  assert.equal(gate32.mode, 'uint32');
  assert.equal(gate32.maxSequence, MAX_SEQUENCE_32);

  // Проверка кодирования/декодирования всех полей 32-битного слова.
  const encoded = encodeGateWord32({
    phase: GATE_PHASE.started,
    candidateAuthorized: true,
    candidate: MAX_SEQUENCE_32,
    applied: 1234,
  });
  assert.deepEqual(decodeGateWord32(encoded), {
    phase: GATE_PHASE.started,
    candidateAuthorized: true,
    candidate: MAX_SEQUENCE_32,
    applied: 1234,
  });

  // Атомарные переходы в 32-битном режиме.
  assert.equal(readGateState(gate32).phase, GATE_PHASE.pending);
  assert.equal(tryAuthorizeGate(gate32), true);
  assert.equal(tryStartGate(gate32), true);
  assert.equal(closeGate(gate32), GATE_PHASE.interrupted);
  assert.equal(tryStartGate(gate32), false);

  // Полный цикл Runtime на 32-битной ячейке.
  const clock = createFakeClock();
  const backends = createFakeBackends();
  const runtime = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    createGate: () => createSessionGate('uint32'),
  });
  assert.deepEqual(await runtime.prepare(createValidScene()), { ok: true, value: undefined });
  assert.deepEqual(await runtime.start(), { ok: true, value: undefined });
  assert.equal(backends.stats.lastGate.mode, 'uint32');
  assert.equal(readGateState(backends.stats.lastGate).phase, GATE_PHASE.started);
  assert.deepEqual(await runtime.stop(), { ok: true, value: undefined });
  assert.equal(readGateState(backends.stats.lastGate).phase, GATE_PHASE.interrupted);
});

test('Регрессии ревью: reject графики указывает graphics, неверный ACK update отклоняется', async () => {
  const clock = createFakeClock();
  const rejectingGraphics = createFakeBackends({
    onGraphicsPrepare: () => Promise.reject(new Error('GPU init crash')),
  });
  const runtime = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: rejectingGraphics.graphics,
    audio: rejectingGraphics.audio,
    clock,
  });
  const prepRes = await runtime.prepare(createValidScene());
  assert.deepEqual(prepRes, {
    ok: false,
    error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true },
  });

  // Неверный sequence в ACK updateParameters отклоняется с update-timeout.
  const badUpdateBackends = createFakeBackends();
  const origAudioPrepare = badUpdateBackends.audio.prepare;
  badUpdateBackends.audio.prepare = async (plan, ctx, report) => {
    const res = await origAudioPrepare(plan, ctx, report);
    if (!res.ok) return res;
    res.value.stageParameters = async (update, stageCtx) => ({
      ok: true,
      value: { output: 'audio', scope: stageCtx.scope, sequence: update.sequence + 99, firstAudioFrame: update.firstAudioFrame },
    });
    return res;
  };
  const runtime2 = createRuntimeLifecycle({
    registry: createTestRegistry(),
    graphics: badUpdateBackends.graphics,
    audio: badUpdateBackends.audio,
    clock,
  });
  await runtime2.prepare(createValidScene());
  await runtime2.start();
  const updRes = await runtime2.updateParameters(createValidScene().context.parameters);
  assert.deepEqual(updRes, { ok: false, error: { code: 'update-timeout' } });
});

test('Аудит 64/32-битной атомарной ячейки: границы, запрет переполнения, CAS кандидата и короткий буфер', () => {
  for (const mode of ['biguint64', 'uint32']) {
    const gate = createSessionGate(mode);
    assert.notEqual(gate, null);
    const maxSeq = mode === 'biguint64' ? MAX_SEQUENCE_64 : MAX_SEQUENCE_32;
    const encode = mode === 'biguint64' ? encodeGateWord : encodeGateWord32;
    const decode = mode === 'biguint64' ? decodeGateWord : decodeGateWord32;

    // Граничный максимум (включая старший бит 31 в uint32) кодируется и декодируется без потери битов.
    const edge = { phase: GATE_PHASE.interrupted, candidateAuthorized: true, candidate: maxSeq, applied: maxSeq };
    assert.deepEqual(decode(encode(edge)), edge);

    // Тихое переполнение, отрицательные значения, NaN и невалидная фаза запрещены.
    assert.throws(() => encode({ ...edge, candidate: maxSeq + 1 }), RangeError);
    assert.throws(() => encode({ ...edge, applied: -1 }), RangeError);
    assert.throws(() => encode({ ...edge, candidate: Number.NaN }), RangeError);
    assert.throws(() => encode({ ...edge, phase: 5n }), RangeError);

    // Полный цикл кандидата и атомарное закрытие с сохранением applied.
    assert.equal(tryAuthorizeGate(gate), true);
    assert.equal(tryStartGate(gate), true);
    assert.equal(tryStageCandidate(gate, maxSeq + 1), false);
    assert.equal(tryStageCandidate(gate, 1), true);
    assert.equal(tryStageCandidate(gate, 2), false); // слот занят
    assert.equal(tryApplyCandidate(gate, 1), false); // ещё не авторизован
    assert.equal(tryAuthorizeCandidate(gate, 1), true);
    assert.equal(tryApplyCandidate(gate, 1), true);
    assert.deepEqual(readGateState(gate), {
      phase: GATE_PHASE.started,
      candidateAuthorized: false,
      candidate: 0,
      applied: 1,
    });

    // Новый кандидат отменяется, затем ставится ещё один и закрывается через closeGate.
    assert.equal(tryStageCandidate(gate, 2), true);
    assert.equal(tryCancelCandidate(gate, 2), true);
    assert.equal(tryStageCandidate(gate, maxSeq), true);
    assert.equal(closeGate(gate), GATE_PHASE.interrupted);
    assert.deepEqual(readGateState(gate), {
      phase: GATE_PHASE.interrupted,
      candidateAuthorized: false,
      candidate: 0,
      applied: 1,
    });
    assert.equal(tryApplyCandidate(gate, maxSeq), false);
  }

  // Защита от обрезанного SharedArrayBuffer.
  const tinyGate = { buffer: new SharedArrayBuffer(2), mode: 'uint32', maxSequence: MAX_SEQUENCE_32 };
  assert.throws(() => readGateState(tinyGate), RangeError);
});
