'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validateSemanticParameters } = require('./.generated/parameters/src/index.js');
const { validateSemanticContext } = require('./.generated/scenes/src/index.js');

const baseline = Object.freeze({
  energy: 0.2, valence: 0.5, tension: 0.1, warmth: 0.7, depth: 0.8, density: 0.4,
  organic: 0.6, motion: 0.3, complexity: 0.5, rhythm: 0.7, variation: 0,
});

function context(overrides = {}) {
  return { version: 1, profile: 'fluid', parameters: { ...baseline }, ...overrides };
}

function assertInvalid(result, path, reason) {
  assert.deepEqual(result, { ok: false, error: { code: 'invalid-input', path, reason } });
}

test('Контекст версии 1 принимает все семь объявленных профилей', () => {
  for (const profile of ['fluid', 'geometric', 'organic', 'atmospheric', 'abstract', 'particle', 'resonance']) {
    const input = context({ profile });
    assert.deepEqual(validateSemanticContext(input), { ok: true, value: input });
  }
});

test('Границы 0 и 1 допустимы для всех параметров', () => {
  for (const boundary of [0, 1]) {
    const parameters = Object.fromEntries(Object.keys(baseline).map((name) => [name, boundary]));
    assert.deepEqual(validateSemanticContext(context({ parameters })).value.parameters, parameters);
  }
  const result = validateSemanticParameters({ ...baseline, variation: -0 });
  assert.equal(Object.is(result.value.variation, 0), true);
});

test('Все поля контекста и все 11 параметров обязательны', () => {
  for (const key of ['version', 'profile', 'parameters']) {
    const input = context();
    delete input[key];
    assertInvalid(validateSemanticContext(input), `$.${key}`, 'missing-field');
  }
  for (const key of Object.keys(baseline)) {
    const input = context();
    delete input.parameters[key];
    assertInvalid(validateSemanticContext(input), `$.parameters.${key}`, 'missing-field');
  }
});

test('Неизвестная версия отличима от некорректного значения версии', () => {
  assert.deepEqual(validateSemanticContext({ version: 2, otherFormat: {} }), {
    ok: false, error: { code: 'unsupported-version', path: '$.version', version: 2 },
  });
  for (const version of ['1', null, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assertInvalid(validateSemanticContext(context({ version })), '$.version', 'invalid-version');
  }
});

test('Профиль должен совпадать с объявленным идентификатором', () => {
  for (const profile of ['Fluid', 'custom', '', 1, null]) {
    assertInvalid(validateSemanticContext(context({ profile })), '$.profile', 'unknown-profile');
  }
});

test('Для каждого параметра проверяются тип, конечность и диапазон', () => {
  const rejected = [
    ['0.5', 'expected-number'], [undefined, 'expected-number'], [null, 'expected-number'],
    [NaN, 'non-finite'], [Infinity, 'non-finite'], [-Infinity, 'non-finite'],
    [-0.001, 'out-of-range'], [1.001, 'out-of-range'],
  ];
  for (const key of Object.keys(baseline)) {
    for (const [value, reason] of rejected) {
      const parameters = { ...baseline, [key]: value };
      assertInvalid(validateSemanticContext(context({ parameters })), `$.parameters.${key}`, reason);
    }
  }
});

test('Технические настройки и посторонние поля исключены из контекста и набора параметров', () => {
  assertInvalid(validateSemanticContext(context({ quality: 'low' })), '$["quality"]', 'unexpected-field');
  const parameters = { ...baseline, userId: '123' };
  assertInvalid(validateSemanticContext(context({ parameters })), '$.parameters["userId"]', 'unexpected-field');
});

test('Массивы, примитивы и объекты с пользовательским прототипом отклоняются', () => {
  for (const input of [null, undefined, [], 1, 'fluid', Object.create(context())]) {
    assertInvalid(validateSemanticContext(input), '$', 'expected-record');
  }
  assertInvalid(validateSemanticContext(context({ parameters: [] })), '$.parameters', 'expected-record');
  const plainRecord = Object.assign(Object.create(null), context());
  assert.equal(validateSemanticContext(plainRecord).ok, true);
});

test('Аксессоры не вызываются, а ошибка при чтении прокси возвращается как результат', () => {
  let accessed = false;
  const parameters = { ...baseline };
  Object.defineProperty(parameters, 'energy', { get() { accessed = true; return 0.5; }, enumerable: true });
  assertInvalid(validateSemanticContext(context({ parameters })), '$.parameters.energy', 'invalid-property');
  assert.equal(accessed, false);
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  assertInvalid(validateSemanticContext(proxy), '$', 'unreadable-record');
});

test('Проверенный контекст и обновление отделены от входных объектов и заморожены', () => {
  const input = context();
  const snapshot = validateSemanticContext(input).value;
  const update = validateSemanticParameters(input.parameters).value;
  input.profile = 'particle';
  input.parameters.energy = 1;
  assert.equal(snapshot.profile, 'fluid');
  assert.equal(snapshot.parameters.energy, baseline.energy);
  assert.equal(update.energy, baseline.energy);
  assert.notEqual(snapshot.parameters, input.parameters);
  assert.notEqual(update, input.parameters);
  assert.throws(() => { snapshot.profile = 'abstract'; }, TypeError);
  assert.throws(() => { snapshot.parameters.energy = 1; }, TypeError);
  assert.throws(() => { update.energy = 1; }, TypeError);
});
