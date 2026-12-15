const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');

const { createProfileRegistry } = require('./.generated/profiles/src/index.js');
const { createRuntimeLifecycle } = require('./.generated/runtime/src/index.js');
const {
  SDK_LIMITS,
  createLoadDiagnostics,
  createPublicEngine,
  getActiveEngineInstancesCount,
  normalizeUntrustedRecord,
} = require('./.generated/sdk/src/index.js');

function createFakeClock() {
  let nowMs = 1000;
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

function createParams(energy = 0.3) {
  return {
    energy, valence: 0.55, tension: 0.25, warmth: 0.65, depth: 0.6,
    density: 0.5, organic: 0.55, motion: 0.45, complexity: 0.5, rhythm: 0.4, variation: 0.2,
  };
}

function createScene(energy = 0.3, seed = 4242) {
  return {
    version: 1,
    seed,
    context: { version: 1, profile: 'fluid', parameters: createParams(energy) },
  };
}

function createRegistry() {
  const registry = createProfileRegistry({
    graphics: (id) => id === 'sdk.g',
    audio: (id) => id === 'sdk.a',
  });
  registry.register({
    id: 'fluid',
    revision: 1,
    programs: { graphics: 'sdk.g', audio: 'sdk.a' },
    sample: () => ({ centerX: 0, centerY: 0, spread: 0.5, depth: 0.5, activity: 0.5, pulse: 0.5 }),
  });
  return registry;
}

function createBackends(overrides = {}) {
  let frame = 0;
  const staged = [];
  const stageContexts = [];
  let graphicsReport = null;
  let lastActiveScope = null;
  const graphics = {
    async prepare(_plan, ctx, report) {
      graphicsReport = report;
      lastActiveScope = ctx.scope;
      if (overrides.onGraphicsPrepare) await overrides.onGraphicsPrepare();
      return {
        ok: true,
        value: {
          output: 'graphics',
          async arm(start, armCtx) {
            lastActiveScope = armCtx.scope;
            return { ok: true, value: { output: 'graphics', scope: armCtx.scope, firstAudioFrame: start.firstAudioFrame } };
          },
          async stageParameters(update, ctx) {
            staged.push(update);
            stageContexts.push(ctx);
            if (overrides.onGraphicsStage) await overrides.onGraphicsStage(update, ctx);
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
    async prepare() {
      return {
        ok: true,
        value: {
          output: 'audio',
          async activate() { return { ok: true, value: undefined }; },
          anchor() { return { ok: true, value: { frame, sampleRate: 48000, monotonicMilliseconds: 0 } }; },
          silence() {},
          async arm(start, ctx) {
            return { ok: true, value: { output: 'audio', scope: ctx.scope, firstAudioFrame: start.firstAudioFrame } };
          },
          async stageParameters(update, ctx) {
            return { ok: true, value: { output: 'audio', scope: ctx.scope, sequence: update.sequence, firstAudioFrame: update.firstAudioFrame } };
          },
          async pause() { return { ok: true, value: undefined }; },
          async dispose() {},
        },
      };
    },
  };
  return {
    graphics,
    audio,
    staged,
    stageContexts,
    triggerBackendInterrupt: () => {
      if (graphicsReport && lastActiveScope) {
        graphicsReport({ type: 'interruption', output: 'graphics', scope: lastActiveScope });
      }
    },
    advanceFrames: (n) => { frame += n; },
  };
}

test('Валидация настроек createPublicEngine, лимит экземпляров и освобождение слота при dispose', async () => {
  const clock = createFakeClock();
  const backends = createBackends();
  const baseOpts = { registry: createRegistry(), graphics: backends.graphics, audio: backends.audio, clock };

  assert.equal(createPublicEngine({ ...baseOpts, volume: -0.1 }).ok, false);
  assert.equal(createPublicEngine({ ...baseOpts, volume: 1.5 }).ok, false);
  assert.equal(createPublicEngine({ ...baseOpts, quality: 'ultra' }).ok, false);
  assert.equal(createPublicEngine({ ...baseOpts, maxInstances: Number.NaN }).ok, false);
  assert.equal(createPublicEngine({ ...baseOpts, maxInstances: 0 }).ok, false);
  assert.equal(createPublicEngine({ ...baseOpts, minPrepareIntervalMs: Number.NaN }).ok, false);
  assert.equal(createPublicEngine({ ...baseOpts, minPrepareIntervalMs: -10 }).ok, false);

  // Getter в options.volume отклоняется без вызова.
  let optGetterCalled = false;
  const optsWithGetter = { ...baseOpts };
  Object.defineProperty(optsWithGetter, 'volume', {
    enumerable: true,
    get() { optGetterCalled = true; return 0.5; },
  });
  assert.equal(createPublicEngine(optsWithGetter).ok, false);
  assert.equal(optGetterCalled, false);

  const before = getActiveEngineInstancesCount();
  const e1 = createPublicEngine({ ...baseOpts, maxInstances: before + 2 });
  const e2 = createPublicEngine({ ...baseOpts, maxInstances: before + 2 });
  const e3 = createPublicEngine({ ...baseOpts, maxInstances: before + 2 });
  assert.equal(e1.ok, true);
  assert.equal(e2.ok, true);
  assert.deepEqual(e3, { ok: false, error: { code: 'capacity-exceeded' } });

  // Идемпотентный dispose освобождает ровно один слот.
  await e1.value.dispose();
  await e1.value.dispose();
  assert.equal(getActiveEngineInstancesCount(), before + 1);

  const e4 = createPublicEngine({ ...baseOpts, maxInstances: before + 2 });
  assert.equal(e4.ok, true);
  await e2.value.dispose();
  await e4.value.dispose();
  assert.equal(getActiveEngineInstancesCount(), before);
});

test('Cross-realm объекты принимаются безопасно, а огромные объекты, циклы и аксессоры отклоняются', async () => {
  // Настоящий объект из другого JS realm (имитация iframe).
  const crossRealmScene = vm.runInNewContext(`({
    version: 1,
    seed: 777,
    context: {
      version: 1,
      profile: 'fluid',
      parameters: {
        energy: 0.4, valence: 0.6, tension: 0.2, warmth: 0.7, depth: 0.5,
        density: 0.5, organic: 0.6, motion: 0.4, complexity: 0.5, rhythm: 0.3, variation: 0.1
      }
    }
  })`);
  assert.notEqual(Object.getPrototypeOf(crossRealmScene), Object.prototype);

  const clock = createFakeClock();
  const backends = createBackends();
  const created = createPublicEngine({
    registry: createRegistry(), graphics: backends.graphics, audio: backends.audio, clock,
  });
  assert.equal(created.ok, true);
  const engine = created.value;

  assert.deepEqual(await engine.prepare(crossRealmScene), { ok: true, value: undefined });
  assert.equal(engine.snapshot().scene.seed, 777);

  // Чрезмерно большой объект (> maxRecordKeys) отклоняется без падения.
  const huge = {};
  for (let i = 0; i < 500; i += 1) huge[`k${i}`] = i;
  assert.equal(normalizeUntrustedRecord(huge).ok, false);

  // Циклическая ссылка и аксессор (getter не вызывается!) отклоняются.
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(normalizeUntrustedRecord(cyclic).ok, false);

  let getterCalled = false;
  const withGetter = vm.runInNewContext('({})');
  Object.defineProperty(withGetter, 'energy', {
    enumerable: true,
    get() { getterCalled = true; return 0.5; },
  });
  assert.equal(normalizeUntrustedRecord(withGetter).ok, false);
  assert.equal(getterCalled, false);

  // Пользовательский класс, Date, __proto__ (prototype pollution), Symbol-ключ и Symbol.toStringTag getter отклоняются.
  assert.equal(normalizeUntrustedRecord(new Date()).ok, false);
  assert.equal(normalizeUntrustedRecord(JSON.parse('{"__proto__":{"polluted":true}}')).ok, false);
  assert.equal(normalizeUntrustedRecord({ [Symbol('secret')]: 1 }).ok, false);

  let tagGetterCalled = false;
  const fakeCrossRealm = Object.create(Object.create(null));
  Object.defineProperty(fakeCrossRealm, Symbol.toStringTag, {
    get() { tagGetterCalled = true; return 'Object'; },
  });
  assert.equal(normalizeUntrustedRecord(fakeCrossRealm).ok, false);
  assert.equal(tagGetterCalled, false);

  await engine.dispose();
});

test('Копирование входа до первого await, неизменяемость снимков, coalescing обновлений и rate-limit prepare', async () => {
  const clock = createFakeClock();
  const prepGate = createDeferred();
  const stageGate = createDeferred();
  let firstStage = true;
  const backends = createBackends({
    onGraphicsPrepare: () => prepGate.promise,
    onGraphicsStage: () => {
      if (firstStage) {
        firstStage = false;
        return stageGate.promise;
      }
      return Promise.resolve();
    },
  });

  const created = createPublicEngine({
    registry: createRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    minPrepareIntervalMs: 100,
  });
  assert.equal(created.ok, true);
  const engine = created.value;

  // Мутируем входную сцену сразу после вызова prepare() (до завершения await).
  const mutableScene = createScene(0.25, 1111);
  const prepPromise = engine.prepare(mutableScene);
  mutableScene.seed = 99999;
  mutableScene.context.parameters.energy = 0.99;

  // Повторный prepare во время preparing отклоняется по таблице состояний (invalid-state).
  assert.deepEqual(await engine.prepare(createScene(0.5)), { ok: false, error: { code: 'invalid-state' } });

  prepGate.resolve();
  assert.deepEqual(await prepPromise, { ok: true, value: undefined });
  const snap = engine.snapshot();
  assert.equal(snap.scene.seed, 1111);
  assert.equal(snap.scene.context.parameters.energy, 0.25);
  assert.ok(Object.isFrozen(snap));
  assert.ok(Object.isFrozen(snap.scene.context.parameters));

  // Rate-limit на повторный prepare из легального состояния stopped раньше 100 мс.
  await engine.stop();
  assert.deepEqual(await engine.prepare(createScene(0.5)), { ok: false, error: { code: 'capacity-exceeded' } });
  clock.advance(100);
  assert.deepEqual(await engine.prepare(createScene(0.25, 1111)), { ok: true, value: undefined });

  await engine.start();

  // Объединение (coalescing) конкурентных updateParameters: 2-й отменяется, 3-й применяется после 1-го.
  const p1 = createParams(0.4);
  const u1 = engine.updateParameters(p1);
  p1.energy = 0.95; // мутация после вызова не должна повлиять на u1!
  const u2 = engine.updateParameters(createParams(0.6));
  const u3 = engine.updateParameters(createParams(0.8));

  assert.deepEqual(await u2, { ok: false, error: { code: 'cancelled' } });
  stageGate.resolve();
  assert.deepEqual(await u1, { ok: true, value: undefined });
  assert.deepEqual(await u3, { ok: true, value: undefined });

  assert.equal(backends.staged.length, 2);
  assert.equal(backends.staged[0].transition.to.energy, 0.4);
  assert.equal(backends.staged[1].transition.to.energy, 0.8);

  await engine.dispose();
});

test('Косвенная диагностика нагрузки с гистерезисом и без ложного вывода о перегреве', () => {
  const diag = createLoadDiagnostics({
    targetFrameMs: 20,
    degradeAfterFrames: 4,
    recoverAfterFrames: 6,
  });

  assert.equal(diag.assessment().thermalInference, 'unsupported');
  assert.equal(diag.assessment().suggestedQuality, 'high');

  // 4 тяжёлых кадра подряд -> деградация качества до low.
  for (let i = 0; i < 4; i += 1) diag.recordFrame(32, false);
  const degraded = diag.assessment();
  assert.equal(degraded.suggestedQuality, 'low');
  assert.equal(degraded.thermalInference, 'unsupported');
  assert.ok(degraded.status === 'degraded' || degraded.status === 'overloaded');

  // 3 хороших кадра недостаточно для восстановления (гистерезис = 6).
  for (let i = 0; i < 3; i += 1) diag.recordFrame(12, false);
  assert.equal(diag.assessment().suggestedQuality, 'low');

  // Ещё 3 хороших кадра -> восстановление high / nominal.
  for (let i = 0; i < 3; i += 1) diag.recordFrame(12, false);
  assert.equal(diag.assessment().suggestedQuality, 'high');
  assert.equal(diag.assessment().status, 'nominal');

  // Серия перегрузок аудио -> overloaded; после восстановления одиночный всплеск даёт degraded, а не сразу overloaded.
  diag.recordAudioBlock(true);
  diag.recordAudioBlock(true);
  diag.recordAudioBlock(true);
  assert.equal(diag.assessment().status, 'overloaded');
  assert.equal(diag.assessment().suggestedQuality, 'low');

  diag.recordAudioBlock(false);
  for (let i = 0; i < 6; i += 1) diag.recordFrame(12, false);
  assert.equal(diag.assessment().status, 'nominal');
  assert.equal(diag.assessment().suggestedQuality, 'high');

  diag.recordAudioBlock(true);
  assert.equal(diag.assessment().status, 'degraded');
});

test('Изоляция ошибок подписчика и безопасная реентрантность через PublicEngine', async () => {
  const clock = createFakeClock();
  const backends = createBackends();
  const listenerErrors = [];
  const created = createPublicEngine({
    registry: createRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    onListenerError: (err) => listenerErrors.push(err),
  });
  assert.equal(created.ok, true);
  const engine = created.value;

  const seenStates = [];
  let reentrantStopPromise = null;
  engine.subscribe(() => {
    throw new Error('ошибка пользовательского подписчика');
  });
  engine.subscribe((event) => {
    if (event.type === 'state') {
      assert.ok(Object.isFrozen(event.snapshot));
      seenStates.push(event.snapshot.state);
      if (event.snapshot.state === 'running' && !reentrantStopPromise) {
        reentrantStopPromise = engine.stop();
      }
    }
  });

  await engine.prepare(createScene());
  await engine.start();
  assert.ok(reentrantStopPromise !== null);
  assert.deepEqual(await reentrantStopPromise, { ok: true, value: undefined });
  assert.equal(engine.snapshot().state, 'stopped');
  assert.ok(listenerErrors.length >= 3);
  assert.ok(seenStates.includes('running'));
  assert.ok(seenStates.includes('stopped'));

  await engine.dispose();
});

test('Регрессии ревью #7: потолок maxInstances, Proxy getPrototypeOf, custom null-proto, disposed prepare и float-стабильность диагностики', async () => {
  const clock = createFakeClock();
  const backends = createBackends();
  const baseOpts = { registry: createRegistry(), graphics: backends.graphics, audio: backends.audio, clock };

  // 1. Нельзя обойти глобальный потолок SDK_LIMITS.maxInstances.
  assert.equal(createPublicEngine({ ...baseOpts, maxInstances: SDK_LIMITS.maxInstances + 1 }).ok, false);

  // 2. Враждебный Proxy с бросающей ловушкой getPrototypeOf возвращает unreadable-record, а не падает исключением.
  const throwingProxy = new Proxy({}, {
    getPrototypeOf() { throw new Error('boom'); },
  });
  assert.deepEqual(normalizeUntrustedRecord(throwingProxy), {
    ok: false,
    error: { code: 'invalid-input', path: '$', reason: 'unreadable-record' },
  });
  assert.deepEqual(createPublicEngine(throwingProxy), {
    ok: false,
    error: { code: 'invalid-input', path: '$', reason: 'unreadable-record' },
  });

  // 3. Объект с пользовательским прототипом (даже если прототип прототипа === null) отклоняется.
  const customNullProto = Object.assign(Object.create(null), { evil: 1 });
  const fakePlain = Object.create(customNullProto);
  fakePlain.a = 1;
  assert.equal(normalizeUntrustedRecord(fakePlain).ok, false);

  // 4. Getter на options.registry отклоняется без вызова.
  let registryGetterCalled = false;
  const optsWithRegistryGetter = { graphics: backends.graphics, audio: backends.audio, clock };
  Object.defineProperty(optsWithRegistryGetter, 'registry', {
    enumerable: true,
    get() { registryGetterCalled = true; return createRegistry(); },
  });
  assert.equal(createPublicEngine(optsWithRegistryGetter).ok, false);
  assert.equal(registryGetterCalled, false);

  // 5. prepare() и updateParameters() на disposed-движке возвращают invalid-state, даже в окне minPrepareIntervalMs.
  const created = createPublicEngine({ ...baseOpts, minPrepareIntervalMs: 10_000 });
  assert.equal(created.ok, true);
  const engine = created.value;
  await engine.prepare(createScene());
  await engine.dispose();
  assert.deepEqual(await engine.prepare(createScene()), { ok: false, error: { code: 'invalid-state' } });
  assert.deepEqual(await engine.updateParameters(createParams()), { ok: false, error: { code: 'invalid-state' } });

  // 6. LoadDiagnostics устойчив к экстремальному frameMs=1e308 и не копит float64-дрейф.
  const diag = createLoadDiagnostics({ windowSize: 4, targetFrameMs: 20 });
  diag.recordFrame(1e308, false);
  assert.ok(Number.isFinite(diag.assessment().averageFrameMs));
  for (let i = 0; i < 4; i += 1) diag.recordFrame(16, false);
  assert.equal(diag.assessment().averageFrameMs, 16);
});

test('Динамические лимиты под нагрузкой: расширение таймаутов атомарных операций, maxTotalNodes и реактивная отмена при прерывании бэкенда', async () => {
  // 1. Защита от экспоненциального дерева: на каждом уровне <= 30 ключей (< maxRecordKeys=32),
  // глубина = 2 (< maxInputDepth=6), но всего 30 * 10 = 300 узлов (> maxTotalNodes=256).
  const wideTree = {};
  for (let i = 0; i < 30; i += 1) {
    const branch = {};
    for (let j = 0; j < 10; j += 1) branch[`v${j}`] = j;
    wideTree[`b${i}`] = branch;
  }
  const wideRes = normalizeUntrustedRecord(wideTree);
  assert.equal(wideRes.ok, false);
  assert.equal(wideRes.error.code, 'invalid-input');
  assert.equal(wideRes.error.reason, 'out-of-range');

  // 2. Адаптивные бюджеты операций: при overloaded бюджет updateMs удваивается (500 -> 1000 мс),
  // а stopMs/disposeMs не раздуваются; качество low из опций учитывается в diagnostics().
  const clock = createFakeClock();
  const backends = createBackends();
  const created = createPublicEngine({
    registry: createRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    quality: 'low',
    timeouts: { updateMs: 500, startupMs: 1000, stopMs: 1500, disposeMs: 1500 },
    diagnostics: { targetFrameMs: 20, degradeAfterFrames: 4, recoverAfterFrames: 6 },
  });
  assert.equal(created.ok, true);
  const engine = created.value;

  // Фиксированное качество 'low' отражается в diagnostics() даже в nominal.
  assert.equal(engine.diagnostics().suggestedQuality, 'low');
  assert.equal(engine.diagnostics().effectiveLimits.timeouts.updateMs, 500);
  assert.equal(engine.diagnostics().effectiveLimits.minUpdateIntervalMs, 0);

  await engine.prepare(createScene());
  await engine.start();

  // В nominal: фактический дедлайн updateParameters в бэкенде = now + 500.
  const t0 = clock.now();
  await engine.updateParameters(createParams(0.4));
  assert.equal(backends.stageContexts[0].deadlineMilliseconds - t0, 500);

  // Переводим диагностику в overloaded (4 тяжёлых сброшенных кадра).
  for (let i = 0; i < 4; i += 1) engine.reportFrameMetric(38, true);
  const overloaded = engine.diagnostics();
  assert.equal(overloaded.status, 'overloaded');
  assert.equal(overloaded.effectiveLimits.operationTimeoutScale, 2);
  assert.equal(overloaded.effectiveLimits.timeouts.updateMs, 500);
  assert.equal(overloaded.effectiveLimits.timeouts.atomicExtensionMs, 500);
  assert.equal(overloaded.effectiveLimits.timeouts.maxAtomicExtensions, 2);
  assert.equal(overloaded.effectiveLimits.timeouts.startupMs, 2000);
  assert.equal(overloaded.effectiveLimits.timeouts.stopMs, 1500);
  assert.equal(overloaded.effectiveLimits.minUpdateIntervalMs, 120);

  // Проматываем часы на 200 мс, чтобы сразу выполнить следующий апдейт (базовый шаг = 500 мс, +2 продления по 500 мс).
  clock.advance(200);
  const t1 = clock.now();
  await engine.updateParameters(createParams(0.55));
  assert.equal(backends.stageContexts[1].deadlineMilliseconds - t1, 500);

  // 3. Динамический троттлинг (minUpdateIntervalMs=120) + реактивная отмена при аппаратном прерывании бэкенда.
  clock.advance(10);
  const throttled1 = engine.updateParameters(createParams(0.65));
  const throttled2 = engine.updateParameters(createParams(0.75));
  // throttled1 схлопывается в пользу throttled2.
  assert.deepEqual(await throttled1, { ok: false, error: { code: 'cancelled' } });

  // Аппаратное прерывание приходит напрямую из бэкенда (минуя engine.handleHostInterruption).
  backends.triggerBackendInterrupt();
  assert.equal(engine.snapshot().state, 'interrupted');
  // Реактивная подписка SDK немедленно отменяет ожидающий throttled2.
  assert.deepEqual(await throttled2, { ok: false, error: { code: 'cancelled' } });

  await engine.dispose();
});

test('Атомарная операция 500 мс + продление 500 мс: раннее освобождение, успех в окне продления и таймаут после исчерпания', async () => {
  const clock = createFakeClock();
  let currentGate = null;
  const backends = createBackends({
    onGraphicsStage: () => (currentGate ? currentGate.promise : Promise.resolve()),
  });

  const created = createPublicEngine({
    registry: createRegistry(),
    graphics: backends.graphics,
    audio: backends.audio,
    clock,
    diagnostics: { targetFrameMs: 20, degradeAfterFrames: 4, recoverAfterFrames: 6 },
  });
  assert.equal(created.ok, true);
  const engine = created.value;
  await engine.prepare(createScene());
  await engine.start();

  // 1. Раннее завершение (15 мс < 500 мс): освобождается немедленно, не ждёт 500 мс.
  currentGate = createDeferred();
  const fastPromise = engine.updateParameters(createParams(0.35));
  clock.advance(15);
  currentGate.resolve();
  assert.deepEqual(await fastPromise, { ok: true, value: undefined });

  // 2. Операция не закончена за 500 мс -> получает продление +500 мс и успешно завершается на 750 мс.
  currentGate = createDeferred();
  const extendedPromise = engine.updateParameters(createParams(0.55));
  clock.advance(500); // сработал первый таймер -> выдано продление +500 мс (до 1000 мс)
  clock.advance(250); // 750 мс: всё ещё в окне продления!
  currentGate.resolve();
  assert.deepEqual(await extendedPromise, { ok: true, value: undefined });

  // 3. Операция не закончена даже после 500 + 500 = 1000 мс -> update-timeout и отмена ячейки.
  currentGate = createDeferred();
  const timedOutPromise = engine.updateParameters(createParams(0.75));
  clock.advance(500);
  clock.advance(500);
  assert.deepEqual(await timedOutPromise, { ok: false, error: { code: 'update-timeout' } });
  currentGate.resolve(); // поздний resolve игнорируется безопасно

  // 4. В состоянии overloaded даётся 2 продления (500 + 500 + 500 = 1500 мс) -> на 1250 мс операция успевает!
  for (let i = 0; i < 4; i += 1) engine.reportFrameMetric(40, true);
  clock.advance(200);
  currentGate = createDeferred();
  const heavyPromise = engine.updateParameters(createParams(0.85));
  clock.advance(500);
  clock.advance(500);
  clock.advance(250); // 1250 мс < 1500 мс
  currentGate.resolve();
  assert.deepEqual(await heavyPromise, { ok: true, value: undefined });

  await engine.dispose();
});

test('Регрессии полного аудита PR #20: валидация вложенных опций, maxAtomicExtensions=0, без побочных эффектов при invalid-state, NaN-лимиты и защита raceWithBudget', async () => {
  const clock = createFakeClock();
  const stageGate = createDeferred();
  let firstStage = true;
  const backends = createBackends({
    onGraphicsStage: () => {
      if (firstStage) {
        firstStage = false;
        return stageGate.promise;
      }
      return Promise.resolve();
    },
  });
  const baseOpts = { registry: createRegistry(), graphics: backends.graphics, audio: backends.audio, clock };

  // 1. Вложенные diagnostics/timeouts с геттерами и невалидные коллбеки отклоняются без исключения и утечки слота.
  const beforeSlots = getActiveEngineInstancesCount();
  const badDiag = {};
  Object.defineProperty(badDiag, 'targetFrameMs', {
    enumerable: true,
    get() { throw new Error('boom'); },
  });
  assert.equal(createPublicEngine({ ...baseOpts, diagnostics: badDiag }).ok, false);
  assert.equal(createPublicEngine({ ...baseOpts, timeouts: null }).ok, false);
  assert.equal(createPublicEngine({ ...baseOpts, maxEventChainDepth: Number.NaN }).ok, false);
  assert.equal(createPublicEngine({ ...baseOpts, onListenerError: 'not-a-fn' }).ok, false);
  assert.equal(getActiveEngineInstancesCount(), beforeSlots);

  // 2. Явный запрет продлений maxAtomicExtensions=0 и atomicExtensionMs=0 не переопределяется профилем overloaded.
  const strictDiag = createLoadDiagnostics({
    degradeAfterFrames: 2,
    baseTimeouts: { updateMs: 500, atomicExtensionMs: 0, maxAtomicExtensions: 0 },
  });
  strictDiag.recordFrame(45, true);
  strictDiag.recordFrame(45, true);
  assert.equal(strictDiag.assessment().status, 'overloaded');
  assert.equal(strictDiag.assessment().effectiveLimits.timeouts.maxAtomicExtensions, 0);
  assert.equal(strictDiag.assessment().effectiveLimits.timeouts.atomicExtensionMs, 0);

  // 3. NaN в NormalizationLimits не отключает лимиты normalizeUntrustedRecord.
  const huge = {};
  for (let i = 0; i < 60; i += 1) huge[`k${i}`] = i;
  assert.equal(
    normalizeUntrustedRecord(huge, '$', {
      maxRecordKeys: Number.NaN,
      maxInputDepth: Number.NaN,
      maxTotalNodes: Number.NaN,
    }).ok,
    false,
  );

  // 4. Незаконные команды (stop в idle, prepare в running) не сбрасывают diagnostics и pendingUpdate; subscribe(null) безопасен.
  const created = createPublicEngine(baseOpts);
  assert.equal(created.ok, true);
  const engine = created.value;
  const noopUnsub = engine.subscribe(null);
  noopUnsub();

  engine.reportFrameMetric(35, true);
  assert.equal(engine.diagnostics().droppedFrames, 1);
  assert.deepEqual(await engine.stop(), { ok: false, error: { code: 'invalid-state' } });
  assert.equal(engine.diagnostics().droppedFrames, 1);

  await engine.prepare(createScene());
  await engine.start();
  const u1 = engine.updateParameters(createParams(0.4));
  const u2 = engine.updateParameters(createParams(0.7));
  // prepare() в running запрещён -> не должен отменять валидный pendingUpdate u2!
  assert.deepEqual(await engine.prepare(createScene()), { ok: false, error: { code: 'invalid-state' } });
  stageGate.resolve();
  assert.deepEqual(await u1, { ok: true, value: undefined });
  assert.deepEqual(await u2, { ok: true, value: undefined });

  await engine.dispose();

  // 5. Исключение в onAtomicBudgetExtended не вызывает deadlock таймера raceWithBudget.
  const rtClock = createFakeClock();
  const stuckGate = createDeferred();
  const rtBackends = createBackends({ onGraphicsStage: () => stuckGate.promise });
  const runtime = createRuntimeLifecycle({
    registry: createRegistry(),
    graphics: rtBackends.graphics,
    audio: rtBackends.audio,
    clock: rtClock,
    timeouts: { updateMs: 500, atomicExtensionMs: 500, maxAtomicExtensions: 1 },
    onAtomicBudgetExtended() { throw new Error('observer crash'); },
  });
  await runtime.prepare(createScene());
  await runtime.start();
  const timedOut = runtime.updateParameters(createParams(0.5));
  rtClock.advance(500);
  rtClock.advance(500);
  assert.deepEqual(await timedOut, { ok: false, error: { code: 'update-timeout' } });
  stuckGate.resolve();
  await runtime.dispose();
});
