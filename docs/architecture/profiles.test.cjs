'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createProfileRegistry, deriveSeed, interpolate } = require('./.generated/profiles/src/index.js');
const { PARAMETER_NAMES } = require('./.generated/parameters/src/index.js');

const prototype = import('../../examples/profile-prototype/.generated/examples/profile-prototype/probe.js');
const programCatalog = { graphics: (id) => id === 'probe.field', audio: (id) => id === 'probe.tone' };
const parameters = Object.freeze(Object.fromEntries(PARAMETER_NAMES.map((name) => [name, 0.4])));
const scene = { version: 1, seed: 319, context: { version: 1, profile: 'fluid', parameters } };

function plan(registry, input = scene) {
  const result = registry.plan(input);
  assert.equal(result.ok, true);
  return result.value;
}

test('Тестовый профиль подключается через реестр, а незарегистрированный профиль возвращает ошибку', async () => {
  const { probeProfile } = await prototype;
  const registry = createProfileRegistry(programCatalog);
  assert.deepEqual(registry.plan(scene), { ok: false, error: { code: 'profile-unavailable' } });
  assert.equal(registry.register(probeProfile).ok, true);
  const result = plan(registry);
  assert.equal(result.id, 'fluid');
  assert.equal(result.graphics.programId, 'probe.field');
  assert.equal(result.audio.programId, 'probe.tone');
  assert.deepEqual(structuredClone(result), result);
  assert.deepEqual(registry.resolve('resonance'), { ok: false, error: { code: 'profile-unavailable' } });
});

test('Реестр отклоняет повторный идентификатор, неизвестный профиль и ошибочную ревизию', async () => {
  const { probeProfile } = await prototype;
  const registry = createProfileRegistry(programCatalog);
  assert.equal(registry.register(probeProfile).ok, true);
  assert.deepEqual(registry.register({ ...probeProfile, revision: 2 }), { ok: false, error: { code: 'duplicate-profile' } });
  assert.deepEqual(registry.register({ ...probeProfile, id: 'foreign' }), {
    ok: false, error: { code: 'invalid-input', path: '$.id', reason: 'unknown-profile' },
  });
  assert.deepEqual(registry.register({ ...probeProfile, id: 'abstract', revision: 0 }), {
    ok: false, error: { code: 'invalid-input', path: '$.revision', reason: 'invalid-version' },
  });
});

test('Регистрация сохраняет снимок программ профиля отдельно от определения', async () => {
  const { probeProfile } = await prototype;
  const registry = createProfileRegistry(programCatalog);
  const definition = { ...probeProfile, programs: { ...probeProfile.programs } };
  registry.register(definition);
  definition.programs.audio = 'changed';
  assert.equal(plan(registry).audio.programId, 'probe.tone');
  assert.throws(() => { registry.resolve('fluid').value.programs.audio = 'changed'; }, TypeError);
});

test('Пространство, графика и звук получают независимые воспроизводимые seed', async () => {
  const { probeProfile } = await prototype;
  const registry = createProfileRegistry(programCatalog);
  registry.register(probeProfile);
  const first = plan(registry);
  assert.deepEqual(first, plan(registry, structuredClone(scene)));
  assert.equal(new Set([first.spatialSeed, first.graphics.seed, first.audio.seed]).size, 3);
  assert.equal(first.spatialSeed, deriveSeed(scene.seed, `fluid/${probeProfile.revision}/space`));
  assert.notEqual(first.spatialSeed, plan(registry, { ...scene, seed: 320 }).spatialSeed);
  const changedRegistry = createProfileRegistry(programCatalog);
  changedRegistry.register({ ...probeProfile, revision: probeProfile.revision + 1 });
  assert.notEqual(first.spatialSeed, plan(changedRegistry).spatialSeed);
});

test('Все 11 параметров влияют на пространственный кадр пробного профиля', async () => {
  const { probeProfile } = await prototype;
  const input = { sessionSeconds: 4.2, seed: 1, effective: parameters };
  const baseline = probeProfile.sample(input);
  assert.deepEqual(probeProfile.sample(input), baseline);
  for (const name of PARAMETER_NAMES) {
    assert.notDeepEqual(probeProfile.sample({ ...input, effective: { ...parameters, [name]: 0.8 } }), baseline, name);
  }
  for (const boundary of [0, 1]) {
    const effective = Object.fromEntries(PARAMETER_NAMES.map((name) => [name, boundary]));
    const { centerX, centerY, ...level } = probeProfile.sample({ ...input, effective });
    assert.ok([centerX, centerY].every((value) => value >= -1 && value <= 1));
    assert.ok(Object.values(level).every((value) => value >= 0 && value <= 1));
  }
});

test('Плавное обновление сохраняет границы и воспроизводит значения на общей шкале времени', async () => {
  const { sampleTransition } = await prototype;
  const target = { ...parameters, energy: 0.9, depth: 0.1 };
  assert.deepEqual(sampleTransition(parameters, target, -0.5), parameters);
  assert.deepEqual(sampleTransition(parameters, target, 1.5), target);
  const halfway = sampleTransition(parameters, target, 0.5);
  assert.equal(halfway.energy, 0.65);
  assert.equal(halfway.depth, 0.25);
  assert.ok(interpolate(0, 1, 0.01) < 0.001);
  assert.ok(interpolate(0, 1, 0.99) > 0.999);
});

test('Некорректное доверенное определение отклоняется целиком и не занимает идентификатор', async () => {
  const { probeProfile } = await prototype;
  const registry = createProfileRegistry(programCatalog);
  for (const [part, path, reason] of [
    [{ programs: { graphics: '', audio: 'probe.tone' } }, '$.programs.graphics', 'invalid-program-id'],
    [{ programs: { graphics: 'probe.field\n', audio: 'probe.tone' } }, '$.programs.graphics', 'invalid-program-id'],
    [{ programs: { graphics: 'probe.field', audio: './tone.js' } }, '$.programs.audio', 'invalid-program-id'],
    [{ sample: null }, '$.sample', 'expected-function'],
  ]) {
    assert.deepEqual(registry.register({ ...probeProfile, ...part }), { ok: false, error: { code: 'invalid-input', path, reason } });
    assert.equal(registry.resolve('fluid').ok, false);
  }
  assert.equal(registry.register(probeProfile).ok, true);
});

test('Перед созданием плана проверяются программы обоих адаптеров', async () => {
  const { probeProfile } = await prototype;
  for (const output of ['graphics', 'audio']) {
    const registry = createProfileRegistry({ ...programCatalog, [output]: () => false });
    assert.equal(registry.register(probeProfile).ok, true);
    assert.deepEqual(registry.plan(scene), {
      ok: false, error: { code: 'profile-program-unavailable', output, programId: probeProfile.programs[output] },
    });
  }
  const registry = createProfileRegistry({ ...programCatalog, audio: () => { throw new Error('Сбой адаптера'); } });
  registry.register(probeProfile);
  assert.deepEqual(registry.plan(scene), { ok: false, error: { code: 'profile-failed', phase: 'prepare' } });
});

test('Неконечный пространственный кадр, значения вне диапазона и исключение дают типизированную ошибку', async () => {
  const { probeProfile } = await prototype;
  const input = { sessionSeconds: 1, seed: 1, effective: parameters };
  const frame = probeProfile.sample(input);
  for (const sample of [
    () => ({ ...frame, pulse: NaN }),
    () => ({ ...frame, centerY: Infinity }),
    () => ({ ...frame, activity: 1.01 }),
    () => ({ ...frame, features: [{ kind: 'branch', from: [0, 0, 0], to: [0, 0, 0], growth: Infinity }] }),
    () => ({ ...frame, features: Array(65).fill({ kind: 'resonant-mode', axis: [0, 0, 1], amplitude: 0.6, phaseTurns: 0.2 }) }),
  ]) {
    const registry = createProfileRegistry(programCatalog);
    registry.register({ ...probeProfile, sample });
    assert.deepEqual(registry.resolve('fluid').value.sample(input), {
      ok: false, error: { code: 'profile-failed', phase: 'sample', reason: 'invalid-frame' },
    });
  }
  const registry = createProfileRegistry(programCatalog);
  registry.register({ ...probeProfile, sample: () => { throw new Error('Ошибка модуля'); } });
  assert.deepEqual(registry.resolve('fluid').value.sample(input), {
    ok: false, error: { code: 'profile-failed', phase: 'sample', reason: 'exception' },
  });
});

test('Общий кадр принимает координаты источника частиц, резонансной моды и ветви', async () => {
  const { probeProfile } = await prototype;
  const registry = createProfileRegistry(programCatalog);
  for (const [id, feature] of [
    ['particle', { kind: 'particle-emitter', position: [0, 0, 0], flow: [0, 0.5, 0], intensity: 0.8 }],
    ['resonance', { kind: 'resonant-mode', axis: [0, 0, 1], phaseTurns: 0.25, amplitude: 0.7 }],
    ['organic', { kind: 'branch', from: [0, -0.5, 0], to: [0.2, 0.5, 0.1], growth: 0.6 }],
  ]) {
    assert.equal(registry.register({ ...probeProfile, id, sample: (input) => ({ ...probeProfile.sample(input), features: [feature] }) }).ok, true);
    const frame = registry.resolve(id).value.sample({ sessionSeconds: 1, seed: 1, effective: parameters });
    assert.equal(frame.ok, true);
    assert.deepEqual(frame.value.features, [feature]);
    assert.deepEqual(structuredClone(frame.value), frame.value);
  }
});

for (const at of [0, 60, 1800]) {
  test(`Интегральная фаза и её производные непрерывны при обновлении на ${at} с`, async () => {
    const { base, next, initialTrajectory, prepareTransition, trajectoryAt, phaseRates, sampleSpace } = await prototype;
    const initial = initialTrajectory(1, base);
    const duration = 0.7;
    const segment = prepareTransition(initial, at, next, duration);
    const start = trajectoryAt(segment, at);
    const end = trajectoryAt(segment, at + duration);
    assert.deepEqual(start, trajectoryAt(initial, at));
    assert.deepEqual(end.effective, next);
    assert.deepEqual(sampleSpace(segment, at), sampleSpace(initial, at));
    const epsilon = 1e-4;
    const from = phaseRates(base);
    const to = phaseRates(next);
    const justInside = trajectoryAt(segment, at + epsilon);
    const beforeEnd = trajectoryAt(segment, at + duration - epsilon);
    const afterEnd = trajectoryAt(segment, at + duration + epsilon);
    for (const name of Object.keys(from)) {
      const slopeIn = (justInside.phases[name] - start.phases[name]) / epsilon;
      const slopeOut = (end.phases[name] - beforeEnd.phases[name]) / epsilon;
      const slopeAfter = (afterEnd.phases[name] - end.phases[name]) / epsilon;
      assert.ok(Math.abs(slopeIn - from[name]) < 1e-5, name);
      if (at > 0) {
        const slopeBefore = (start.phases[name] - trajectoryAt(initial, at - epsilon).phases[name]) / epsilon;
        assert.ok(Math.abs(slopeIn - slopeBefore) < 1e-5, name);
      }
      assert.ok(Math.abs(slopeOut - to[name]) < 1e-5, name);
      assert.ok(Math.abs(slopeAfter - to[name]) < 1e-5, name);
      assert.ok(Math.abs(end.phases[name] - start.phases[name] - duration * (from[name] + to[name]) / 2) < 1e-9, name);
    }
    for (const name of PARAMETER_NAMES) {
      assert.ok(Math.abs(justInside.effective[name] - base[name]) / epsilon < 0.001, name);
      assert.ok(Math.abs(beforeEnd.effective[name] - next[name]) / epsilon < 0.001, name);
    }
  });
}

test('Общая траектория воспроизводится без последовательного обхода пропущенных кадров', async () => {
  const { base, next, initialTrajectory, prepareTransition, sampleSpace, soundControls, trajectoryAt } = await prototype;
  const initial = initialTrajectory(5, base);
  const first = prepareTransition(initial, 60, next, 0.7);
  const second = prepareTransition(first, 1800, base, 0.7);
  const time = 1800.4;
  const direct = sampleSpace(second, time);
  for (const intermediate of [1800, 1800.08, 1800.3]) sampleSpace(second, intermediate);
  assert.deepEqual(sampleSpace(second, time), direct);
  assert.deepEqual(trajectoryAt(second, 1800), trajectoryAt(first, 1800));
  const audio = soundControls(direct);
  assert.deepEqual(soundControls(sampleSpace(structuredClone(second), time)), audio);
  assert.notDeepEqual(soundControls(sampleSpace(second, 1801)), soundControls(sampleSpace(second, 1802)));
});

test('Ранняя просадка остаётся в статистике всей сессии после заполнения скользящего окна', async () => {
  const { createStatistics } = await import('../../examples/profile-prototype/statistics.js');
  const statistics = createStatistics(1, 1000, 720);
  for (let index = 0; index < 21; index += 1) statistics.push(240.2);
  for (let index = 0; index < 1000; index += 1) statistics.push(16.2);
  const { all, rolling } = statistics.report();
  assert.deepEqual(all, { count: 1021, p50: 17, p95: 17, p99: 241, max: 240.2, gaps: 21 });
  assert.deepEqual(rolling, { count: 720, p50: 16.2, p95: 16.2, p99: 16.2, max: 16.2, gaps: 0 });
  statistics.reset();
  assert.deepEqual(statistics.report(), { all: null, rolling: null });
});

test('После передачи кадра профиль не может изменить его повторной записью, включая вложенные ориентиры', async () => {
  const { probeProfile } = await prototype;
  const input = { sessionSeconds: 1, seed: 1, effective: parameters };
  const features = [{ kind: 'branch', from: [0, 0, 0], to: [0, 1, 0], growth: 0.6 }];
  const source = { ...probeProfile.sample(input), features };
  const registry = createProfileRegistry(programCatalog);
  registry.register({ ...probeProfile, sample: () => source });
  const registered = registry.resolve('fluid').value;
  const first = registered.sample(input).value;
  assert.equal(registered.sample(input).value, first);
  assert.throws(() => { source.depth = -1; }, TypeError);
  assert.throws(() => { features[0].to[1] = Infinity; }, TypeError);
  assert.throws(() => { features[0].growth = 2; }, TypeError);
  assert.throws(() => { features.pop(); }, TypeError);
  assert.equal(first.features[0].to[1], 1);
});

test('Предвыделенный аудиосэмплер даёт те же значения, что и пространственный снимок', async () => {
  const { base, next, probePlan, initialTrajectory, prepareTransition, sampleSpace, soundControls, createSoundSampler } = await prototype;
  const segment = prepareTransition(initialTrajectory(probePlan.spatialSeed, base), 1800, next, 0.7);
  const sample = createSoundSampler();
  const output = { frequency: 0, gain: 0, pan: 0 };
  for (const time of [1800, 1800.02, 1800.68, 1800.7, 1801, 1900]) {
    sample(segment, time, output);
    assert.deepEqual(output, soundControls(sampleSpace(segment, time)));
  }
});
