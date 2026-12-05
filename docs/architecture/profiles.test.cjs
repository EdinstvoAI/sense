'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createProfileRegistry, deriveSeed, interpolate } = require('./.generated/profiles/src/index.js');
const { PARAMETER_NAMES } = require('./.generated/parameters/src/index.js');

const prototype = import('../../examples/profile-prototype/.generated/examples/profile-prototype/probe.js');
const parameters = Object.freeze(Object.fromEntries(PARAMETER_NAMES.map((name) => [name, 0.4])));
const scene = { version: 1, seed: 319, context: { version: 1, profile: 'fluid', parameters } };

function plan(registry, input = scene) {
  const result = registry.plan(input);
  assert.equal(result.ok, true);
  return result.value;
}

test('Тестовый профиль подключается через реестр, а незарегистрированный профиль возвращает ошибку', async () => {
  const { probeProfile } = await prototype;
  const registry = createProfileRegistry();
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
  const registry = createProfileRegistry();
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
  const registry = createProfileRegistry();
  const definition = { ...probeProfile, programs: { ...probeProfile.programs } };
  registry.register(definition);
  definition.programs.audio = 'changed';
  assert.equal(plan(registry).audio.programId, 'probe.tone');
  assert.throws(() => { registry.resolve('fluid').value.programs.audio = 'changed'; }, TypeError);
});

test('Пространство, графика и звук получают независимые воспроизводимые seed', async () => {
  const { probeProfile } = await prototype;
  const registry = createProfileRegistry();
  registry.register(probeProfile);
  const first = plan(registry);
  assert.deepEqual(first, plan(registry, structuredClone(scene)));
  assert.equal(new Set([first.spatialSeed, first.graphics.seed, first.audio.seed]).size, 3);
  assert.equal(first.spatialSeed, deriveSeed(scene.seed, 'fluid/1/space'));
  assert.notEqual(first.spatialSeed, plan(registry, { ...scene, seed: 320 }).spatialSeed);
  const changedRegistry = createProfileRegistry();
  changedRegistry.register({ ...probeProfile, revision: 2 });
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
