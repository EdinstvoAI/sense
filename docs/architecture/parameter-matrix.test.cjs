const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  PARAMETER_NAMES,
  VARYING_PARAMETER_NAMES,
  boundaryMargin,
  maxVariationRate,
  sampleVariation,
  writeEffectiveParameters,
} = require('./.generated/parameters/src/index.js');
const {
  PROFILE_VARIATION_SPECS,
  evaluateProfileMatrix,
  writeProfileTargets,
} = require('./.generated/profiles/src/index.js');
const { PROFILE_IDS } = require('./.generated/scenes/src/index.js');

function createNeutralParameters(overrides = {}) {
  const base = {};
  for (const name of PARAMETER_NAMES) {
    base[name] = 0.5;
  }
  return Object.freeze({ ...base, ...overrides });
}

function assertAllFiniteAndPositive(record, label) {
  for (const [key, value] of Object.entries(record)) {
    assert.equal(typeof value, 'number', `${label}.${key} должен быть числом`);
    assert.ok(Number.isFinite(value), `${label}.${key} должен быть конечным`);
    assert.ok(value > 0, `${label}.${key} должен быть положительным`);
  }
}

test('Все 77 сочетаний параметров и профилей влияют на оба выхода в допустимых пределах', () => {
  for (const profile of PROFILE_IDS) {
    for (const paramName of PARAMETER_NAMES) {
      const low = evaluateProfileMatrix(profile, createNeutralParameters({ [paramName]: 0 }), 42, 12.5);
      const mid = evaluateProfileMatrix(profile, createNeutralParameters({ [paramName]: 0.5 }), 42, 12.5);
      const high = evaluateProfileMatrix(profile, createNeutralParameters({ [paramName]: 1 }), 42, 12.5);

      assertAllFiniteAndPositive(low.graphics, `${profile}.${paramName}=0.graphics`);
      assertAllFiniteAndPositive(mid.graphics, `${profile}.${paramName}=0.5.graphics`);
      assertAllFiniteAndPositive(high.graphics, `${profile}.${paramName}=1.graphics`);
      assertAllFiniteAndPositive(low.audio, `${profile}.${paramName}=0.audio`);
      assertAllFiniteAndPositive(mid.audio, `${profile}.${paramName}=0.5.audio`);
      assertAllFiniteAndPositive(high.audio, `${profile}.${paramName}=1.audio`);

      const graphicsDelta = Object.keys(low.graphics).reduce(
        (maxDiff, key) => Math.max(maxDiff, Math.abs(high.graphics[key] - low.graphics[key])),
        0,
      );
      const audioDelta = Object.keys(low.audio).reduce(
        (maxDiff, key) => Math.max(maxDiff, Math.abs(high.audio[key] - low.audio[key])),
        0,
      );

      assert.ok(graphicsDelta > 1e-4, `Параметр ${paramName} должен влиять на графику профиля ${profile}`);
      assert.ok(audioDelta > 1e-4, `Параметр ${paramName} должен влиять на звук профиля ${profile}`);
    }
  }
});

test('Семь профилей дают различимые графические и акустические цели при одинаковых параметрах', () => {
  const input = createNeutralParameters({ variation: 0 });
  const results = PROFILE_IDS.map((id) => evaluateProfileMatrix(id, input, 100, 0));

  for (let i = 0; i < results.length; i += 1) {
    for (let j = i + 1; j < results.length; j += 1) {
      const a = results[i];
      const b = results[j];
      const gDiff = Object.keys(a.graphics).some((k) => Math.abs(a.graphics[k] - b.graphics[k]) > 1e-3);
      const aDiff = Object.keys(a.audio).some((k) => Math.abs(a.audio[k] - b.audio[k]) > 1e-3);
      assert.ok(gDiff, `Графика профилей ${a.profile} и ${b.profile} должна различаться`);
      assert.ok(aDiff, `Звук профилей ${a.profile} и ${b.profile} должен различаться`);
    }
  }
});

test('Модель variation: при variation=0 отклонение равно нулю, а при variation=1 сам variation не дрейфует', () => {
  const zeroBase = createNeutralParameters({ variation: 0 });
  const activeBase = createNeutralParameters({ variation: 1 });

  for (const profile of PROFILE_IDS) {
    const spec = PROFILE_VARIATION_SPECS[profile];
    const zeroResult = sampleVariation(zeroBase, spec, 777, 15.25);
    for (const name of PARAMETER_NAMES) {
      assert.equal(zeroResult[name], zeroBase[name], `${profile}: при variation=0 параметр ${name} не меняется`);
    }

    const activeResult = sampleVariation(activeBase, spec, 777, 15.25);
    assert.equal(activeResult.variation, 1, `${profile}: сам variation не должен автономно изменяться`);
    const anyMoved = VARYING_PARAMETER_NAMES.some((name) => Math.abs(activeResult[name] - activeBase[name]) > 1e-4);
    assert.ok(anyMoved, `${profile}: при variation=1 параметры должны автономно дрейфовать`);
  }
});

test('Модель variation сужает отклонение у границ [0, 1] и сохраняет воспроизводимость', () => {
  assert.equal(boundaryMargin(0), 0);
  assert.equal(boundaryMargin(1), 0);
  assert.equal(boundaryMargin(0.5), 1);

  const edgeBase = createNeutralParameters({
    energy: 0,
    valence: 1,
    tension: 0.02,
    warmth: 0.98,
    variation: 1,
  });

  for (const profile of PROFILE_IDS) {
    const spec = PROFILE_VARIATION_SPECS[profile];
    for (const time of [0, 1.3, 12.7, 60.4, 1800]) {
      const sampleA = sampleVariation(edgeBase, spec, 5150, time);
      const sampleB = sampleVariation(edgeBase, spec, 5150, time);
      assert.deepEqual(sampleA, sampleB, `${profile}: результат при t=${time} должен быть воспроизводим`);
      assert.equal(sampleA.energy, 0, `${profile}: на границе 0 отклонение равно 0`);
      assert.equal(sampleA.valence, 1, `${profile}: на границе 1 отклонение равно 0`);
      for (const name of PARAMETER_NAMES) {
        assert.ok(sampleA[name] >= 0 && sampleA[name] <= 1, `${profile}: ${name} должен оставаться в [0, 1]`);
      }
      assert.ok(Math.abs(sampleA.tension - 0.02) < 0.02, `${profile}: возле границы 0.02 амплитуда сужена`);
      assert.ok(Math.abs(sampleA.warmth - 0.98) < 0.02, `${profile}: возле границы 0.98 амплитуда сужена`);
    }
  }
});

test('Модель variation плавно затухает без скачков и соблюдает предел скорости', () => {
  const spec = PROFILE_VARIATION_SPECS.fluid;
  const dt = 0.05;
  let prev = sampleVariation(createNeutralParameters({ variation: 1 }), spec, 99, 10);

  for (let step = 1; step <= 40; step += 1) {
    const v = Math.max(0, 1 - step / 40);
    const current = sampleVariation(createNeutralParameters({ variation: v }), spec, 99, 10 + step * dt);
    for (const name of VARYING_PARAMETER_NAMES) {
      const rateLimit = maxVariationRate(spec, name);
      assert.ok(rateLimit < 0.1, `Скорость дрейфа ${name} должна быть плавной (${rateLimit})`);
      const stepDiff = Math.abs(current[name] - prev[name]);
      assert.ok(stepDiff < 0.03, `Плавное затухание variation без скачков для ${name}: diff=${stepDiff}`);
    }
    prev = current;
  }
  assert.equal(prev.energy, 0.5);
});

test('Неаллоцирующий буферный расчёт совпадает со снимком и не мутирует входную базу', () => {
  const base = createNeutralParameters({ variation: 0.8 });
  const baseCopy = { ...base };
  const effectiveBuf = {};
  const graphicsBuf = {};
  const audioBuf = {};

  for (const profile of PROFILE_IDS) {
    const spec = PROFILE_VARIATION_SPECS[profile];
    const expected = evaluateProfileMatrix(profile, base, 1234, 45.6);
    writeEffectiveParameters(base, spec, 1234, 45.6, effectiveBuf);
    writeProfileTargets(profile, effectiveBuf, graphicsBuf, audioBuf);

    assert.deepEqual(effectiveBuf, expected.effective);
    assert.deepEqual(graphicsBuf, expected.graphics);
    assert.deepEqual(audioBuf, expected.audio);
  }
  assert.deepEqual(base, baseCopy, 'Исходная база параметров не должна изменяться');
});

test('Конфликтующие комбинации параметров разрешаются без коллапса, мерцания и доминирования шума', () => {
  const conflicts = [
    createNeutralParameters({ energy: 1, tension: 0, variation: 0 }),
    createNeutralParameters({ energy: 0, motion: 1, variation: 0 }),
    createNeutralParameters({ density: 1, depth: 0, variation: 0 }),
    createNeutralParameters({ valence: 0, warmth: 1, variation: 0 }),
    createNeutralParameters({ organic: 1, rhythm: 1, variation: 0 }),
  ];

  for (const profile of PROFILE_IDS) {
    for (const combo of conflicts) {
      const result = evaluateProfileMatrix(profile, combo, 2026, 5);
      assert.ok(result.graphics.pulseAmplitude < 0.6, `${profile}: пульсация не должна вызывать агрессивное мерцание`);
      assert.ok(result.audio.masterGain <= 0.3, `${profile}: громкость должна оставаться в безопасном пределе`);
      assert.ok(
        result.audio.textureNoiseGain <= result.audio.harmonicRichness,
        `${profile}: текстурный шум не должен доминировать над гармоническим слоем`,
      );
    }
  }
});

test('Защита от неконечных значений и глубокая заморозка спецификаций профилей', () => {
  const broken = createNeutralParameters({ energy: Number.NaN, motion: Number.POSITIVE_INFINITY, variation: 1 });
  for (const time of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
    const result = evaluateProfileMatrix('fluid', broken, 42, time);
    assertAllFiniteAndPositive(result.graphics, `broken.t=${time}.graphics`);
    assertAllFiniteAndPositive(result.audio, `broken.t=${time}.audio`);
    for (const name of PARAMETER_NAMES) {
      assert.ok(Number.isFinite(result.effective[name]), `${name} должен быть конечным при сбойном входе`);
      assert.ok(result.effective[name] >= 0 && result.effective[name] <= 1, `${name} должен оставаться в [0, 1]`);
    }
  }

  for (const profile of PROFILE_IDS) {
    const spec = PROFILE_VARIATION_SPECS[profile];
    assert.ok(Object.isFrozen(spec));
    assert.ok(Object.isFrozen(spec.maxAmplitude));
    assert.ok(Object.isFrozen(spec.rateHz));
    assert.ok(Object.isFrozen(spec.couplings));
    for (const list of Object.values(spec.couplings)) {
      assert.ok(Object.isFrozen(list));
      for (const item of list) {
        assert.ok(Object.isFrozen(item));
      }
    }
  }
});
