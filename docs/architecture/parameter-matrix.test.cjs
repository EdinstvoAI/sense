const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  PARAMETER_NAMES,
  VARYING_PARAMETER_NAMES,
  boundaryMargin,
  createVariationScratch,
  maxTransitionVariationRate,
  maxVariationRate,
  sampleVariation,
  variationCurve,
  writeEffectiveParameters,
} = require('./.generated/parameters/src/index.js');
const {
  PROFILE_VARIATION_SPECS,
  evaluateProfileMatrix,
  writeProfileTargets,
} = require('./.generated/profiles/src/index.js');
const { PROFILE_IDS } = require('./.generated/scenes/src/index.js');
const prototypeModule = import('../../examples/profile-prototype/.generated/examples/profile-prototype/probe.js');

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

test('Документированные знаки, монотонность и сетка [0, 0.25, 0.5, 0.75, 1] для всех 7 профилей', () => {
  const directionalExpectations = {
    energy: { graphics: [['fieldContrast', 1], ['warpAmount', 1], ['motionSpeed', 1], ['pulseAmplitude', 1], ['accentSaturation', 1], ['paletteLuminance', 1], ['elementDensity', 1]], audio: [['baseFrequencyHz', 1], ['harmonicRichness', 1], ['filterCutoffHz', 1], ['pulseDepth', 1], ['masterGain', 1]] },
    valence: { graphics: [['paletteLuminance', 1], ['accentSaturation', 1], ['paletteTemperature', 1]], audio: [['baseFrequencyHz', 1], ['filterCutoffHz', 1], ['harmonicSpread', -1], ['reverbMix', 1]] },
    tension: { graphics: [['fieldContrast', 1], ['refraction', 1], ['accentSaturation', 1], ['blurDepth', -1], ['formSoftness', -1], ['paletteLuminance', -1], ['layerSeparation', -1], ['paletteTemperature', -1], ['pulseAmplitude', 1]], audio: [['harmonicSpread', 1], ['filterResonance', 1], ['filterCutoffHz', 1], ['envelopeAttackSec', -1], ['baseFrequencyHz', 1]] },
    warmth: { graphics: [['paletteTemperature', 1], ['blurDepth', 1], ['formSoftness', 1], ['paletteLuminance', 1]], audio: [['baseFrequencyHz', -1], ['filterCutoffHz', -1], ['harmonicRichness', 1]] },
    depth: { graphics: [['layerSeparation', 1], ['blurDepth', 1], ['refraction', 1], ['formSoftness', 1], ['grainAmount', 1], ['elementDensity', 1], ['fieldContrast', -1]], audio: [['reverbMix', 1], ['stereoWidth', 1], ['envelopeAttackSec', 1], ['envelopeReleaseSec', 1], ['filterCutoffHz', -1], ['masterGain', -1], ['baseFrequencyHz', -1]] },
    density: { graphics: [['elementDensity', 1], ['layerSeparation', 1], ['grainAmount', 1]], audio: [['textureNoiseGain', 1], ['masterGain', 1], ['stereoWidth', 1]] },
    organic: { graphics: [['warpAmount', 1], ['formSoftness', 1], ['blurDepth', 1], ['paletteTemperature', 1], ['grainAmount', 1], ['refraction', -1]], audio: [['textureNoiseGain', 1], ['envelopeAttackSec', 1], ['envelopeReleaseSec', 1], ['harmonicSpread', 1], ['filterResonance', -1]] },
    motion: { graphics: [['motionSpeed', 1], ['warpAmount', 1]], audio: [['filterCutoffHz', 1], ['pulseDepth', 1], ['stereoWidth', 1], ['textureNoiseGain', 1]] },
    complexity: { graphics: [['refraction', 1], ['elementDensity', 1], ['layerSeparation', 1], ['fieldContrast', 1], ['warpAmount', 1], ['motionSpeed', 1]], audio: [['harmonicRichness', 1], ['harmonicSpread', 1], ['filterResonance', 1]] },
    rhythm: { graphics: [['pulseAmplitude', 1], ['motionSpeed', 1], ['refraction', 1], ['formSoftness', -1], ['blurDepth', -1], ['accentSaturation', 1], ['warpAmount', 1]], audio: [['pulseDepth', 1], ['filterResonance', 1], ['harmonicRichness', 1], ['baseFrequencyHz', 1], ['envelopeAttackSec', -1], ['envelopeReleaseSec', -1], ['reverbMix', -1], ['masterGain', 1], ['textureNoiseGain', -1]] },
  };
  const grid = [0, 0.25, 0.5, 0.75, 1];
  const bounds = {
    graphics: { fieldContrast: [0.15, 0.92], blurDepth: [0.12, 0.95], refraction: [0.10, 0.92],
      layerSeparation: [0.10, 0.95], formSoftness: [0.18, 0.96], warpAmount: [0.05, 0.95],
      elementDensity: [0.12, 0.95], motionSpeed: [0.04, 1.10], pulseAmplitude: [0.03, 0.58],
      paletteTemperature: [0.05, 0.95], paletteLuminance: [0.18, 0.92], accentSaturation: [0.18, 0.88], grainAmount: [0.01, 0.06] },
    audio: { baseFrequencyHz: [73.42, 329.63], filterCutoffHz: [260, 3600], harmonicRichness: [0.22, 0.96],
      harmonicSpread: [0.05, 0.92], filterResonance: [0.12, 0.82], textureNoiseGain: [0.03, 0.36],
      envelopeAttackSec: [0.06, 1.10], envelopeReleaseSec: [0.20, 1.80], pulseDepth: [0.04, 0.76],
      stereoWidth: [0.15, 0.95], reverbMix: [0.15, 0.85], masterGain: [0.08, 0.28] },
  };

  for (const profile of PROFILE_IDS) {
    for (const [param, checks] of Object.entries(directionalExpectations)) {
      const samples = grid.map((value) =>
        evaluateProfileMatrix(profile, createNeutralParameters({ [param]: value, variation: 0 }), 42, 0));
      for (const [output, targets] of Object.entries(checks)) {
        let changed = false;
        for (const [key, sign] of targets) {
          const [low, high] = bounds[output][key];
          const values = samples.map((sample) => sample[output][key]);
          for (let i = 0; i < values.length; i += 1) {
            assert.ok(values[i] >= low && values[i] <= high, `${profile}.${param} → ${output}.${key}: диапазон`);
            if (i === 0) continue;
            const step = sign * (values[i] - values[i - 1]);
            assert.ok(step >= -1e-12, `${profile}.${param} → ${output}.${key}: знак на шаге ${grid[i]}`);
            if (Math.abs(step) < 1e-12) {
              assert.ok(Math.abs(values[i] - low) < 1e-12 || Math.abs(values[i] - high) < 1e-12,
                `${profile}.${param} → ${output}.${key}: насыщение вне границы`);
            }
            changed ||= step > 1e-12;
          }
        }
        assert.ok(changed, `${profile}.${param}: есть направленное влияние на ${output}`);
      }
    }
  }
});

test('Численная производная variation укладывается в пределы с постоянной и меняющейся базой', async () => {
  const { initialTrajectory, prepareTransition, trajectoryAt } = await prototypeModule;
  const dt = 0.001;
  const base = createNeutralParameters({ energy: 0.4, motion: 0.65, tension: 0.35, variation: 0.85 });

  for (const profile of PROFILE_IDS) {
    const spec = PROFILE_VARIATION_SPECS[profile];
    for (const seed of [13, 13605]) {
      for (const time of [0, 60, 1800]) {
        const a = sampleVariation(base, spec, seed, time);
        const b = sampleVariation(base, spec, seed, time + dt);
        for (const name of VARYING_PARAMETER_NAMES) {
          const empiricalRate = Math.abs(b[name] - a[name]) / dt;
          const theoreticalBound = maxVariationRate(spec, name, base[name], base.variation);
          assert.ok(
            empiricalRate <= theoreticalBound + 1e-5,
            `${profile} t=${time} ${name}: эмпирическая скорость ${empiricalRate} > предела ${theoreticalBound}`,
          );
        }
      }
    }
    const from = createNeutralParameters({ energy: 0.2, variation: 0.2 });
    const to = createNeutralParameters({ energy: 0.8, warmth: 0.05, density: 1, variation: 1 });
    for (const seed of [13, 13605]) {
      for (const time of [0, 60, 1800]) {
        const transition = prepareTransition(initialTrajectory(seed, from), time, to, 0.7);
        for (let offset = 0; offset < 0.7; offset += 0.017) {
          const t = time + offset;
          const a = sampleVariation(trajectoryAt(transition, t).effective, spec, seed, t);
          const b = sampleVariation(trajectoryAt(transition, t + dt).effective, spec, seed, t + dt);
          for (const name of VARYING_PARAMETER_NAMES) {
            const bound = maxTransitionVariationRate(spec, name, from[name], to[name], from.variation, to.variation, 0.7);
            assert.ok(Math.abs(b[name] - a[name]) / dt <= bound + 1e-5, `${profile} t=${t} ${name}: предел перехода`);
          }
        }
      }
    }
  }
});

test('Опорные значения, насыщение и численный эффект конфликтов', () => {
  const zero = Object.fromEntries(PARAMETER_NAMES.map((name) => [name, 0]));
  const evaluate = (patch) => evaluateProfileMatrix('geometric', { ...zero, ...patch }, 42, 0);
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} ≠ ${expected}`);
  const quiet = evaluate({});
  close(quiet.graphics.motionSpeed, 0.072);
  close(quiet.graphics.elementDensity, 0.15);
  close(quiet.audio.baseFrequencyHz, 130.81 * (293.66 / 130.81) ** 0.18);
  close(evaluate({ density: 1 }).graphics.elementDensity, 0.553);
  close(evaluate({ density: 1, depth: 1 }).graphics.elementDensity, 0.77);
  close(evaluate({ energy: 1, motion: 0 }).graphics.pulseAmplitude, 0.188);
  close(evaluate({ energy: 0, motion: 1 }).graphics.motionSpeed, 0.486);
  close(evaluate({ energy: 1, valence: 1, warmth: 1 }).graphics.paletteLuminance, 0.92);
  close(evaluate({ energy: 1, complexity: 1, density: 1, depth: 1 }).graphics.elementDensity, 0.95);
  close(evaluate({ energy: 1, rhythm: 1, density: 1 }).audio.masterGain, 0.28);
  close(evaluate({ rhythm: 1 }).audio.envelopeAttackSec, 0.06);
  close(evaluate({ energy: 1, valence: 1, tension: 1, motion: 1 }).audio.filterCutoffHz, 3400);
});

test('Variation на сетке: амплитудный закон для обоих направлений всех профилей', () => {
  for (const profile of PROFILE_IDS) {
    for (const seed of [13, 13605]) {
      for (const time of [0, 60, 1800]) {
        const evaluate = (variation) => evaluateProfileMatrix(profile, createNeutralParameters({ variation }), seed, time);
        const still = evaluate(0);
        const full = evaluate(1);
        for (const [level, scale] of [[0.25, 0.0859375], [0.5, 0.3125], [0.75, 0.6328125]]) {
          const sample = evaluate(level);
          for (const name of VARYING_PARAMETER_NAMES) {
            const predicted = still.effective[name] + scale * (full.effective[name] - still.effective[name]);
            assert.ok(Math.abs(sample.effective[name] - predicted) < 1e-12, `${profile}.${name} variation=${level}`);
          }
          for (const kind of ['graphics', 'audio']) {
            assert.ok(Object.keys(sample[kind]).some((key) => Math.abs(sample[kind][key] - still[kind][key]) > 1e-5),
              `${profile}: дрейф должен проявиться в ${kind} на t=${time} с seed=${seed}`);
          }
        }
      }
    }
  }
});

test('Независимые аналитические инварианты и мутационная проверка дефектов', () => {
  // Опорные точки, выведенные из контракта, включая асимметричное значение кривой.
  for (const [input, curve, margin] of [[0, 0, 0], [0.25, 0.0859375, 0.75],
    [0.5, 0.3125, 1], [0.75, 0.6328125, 0.75], [1, 1, 0]]) {
    assert.equal(variationCurve(input), curve);
    assert.equal(boundaryMargin(input), margin);
  }

  // Мутационная проверка: обнуление связи в couplings должно менять результат при variation=1.
  const fluidSpec = PROFILE_VARIATION_SPECS.fluid;
  // fluid.energy: 0.045 Гц; связи с motion (0.25 × 0.062) и density (0.15 × 0.048).
  const expectedRate = 0.10 * Math.PI * 2 * (0.65 + 0.35 / ((1 + Math.sqrt(5)) / 2)) * (0.0677 / 1.4);
  assert.ok(Math.abs(maxVariationRate(fluidSpec, 'energy') - expectedRate) < 1e-12, 'Верхняя оценка включает частоты связей');
  assert.equal(maxVariationRate(fluidSpec, 'energy', 1, 0.5), 0);
  assert.equal(maxVariationRate(fluidSpec, 'energy', 0.5, 0), 0);
  const uncoupledSpec = {
    ...fluidSpec,
    couplings: Object.fromEntries(VARYING_PARAMETER_NAMES.map((n) => [n, []])),
  };
  const base = createNeutralParameters({ variation: 1 });
  const withCoupling = sampleVariation(base, fluidSpec, 42, 17.5);
  const withoutCoupling = sampleVariation(base, uncoupledSpec, 42, 17.5);
  const expectedSignal = ((withoutCoupling.energy - 0.5) / 0.10 + 0.25 * (withoutCoupling.motion - 0.5) / 0.15
    + 0.15 * (withoutCoupling.density - 0.5) / 0.11) / 1.40;
  assert.ok(Math.abs(withCoupling.energy - (0.5 + 0.10 * expectedSignal)) < 1e-12, 'Нормированные связи fluid.energy');
  assert.ok(Math.abs(withCoupling.energy - withoutCoupling.energy) > 1e-4, 'Обнуление связи должно обнаруживаться');

  // Переиспользуемый scratch даёт идентичный результат и не мутирует вход.
  const scratch = createVariationScratch();
  const out = {};
  writeEffectiveParameters(base, fluidSpec, 42, 17.5, out, scratch);
  assert.deepEqual(out, withCoupling);
});

test('Буферы прототипа изолированы по sampler, профилю и seed', async () => {
  const { base, initialTrajectory, probePlan, resolveProfileId, createGraphicsSampler, createRichSoundSampler } = await prototypeModule;
  assert.equal(resolveProfileId('unknown-profile'), 'fluid');
  assert.equal(resolveProfileId('resonance'), 'resonance');

  const seed = probePlan.spatialSeed;
  const segment = initialTrajectory(seed, base);
  const sampler = createRichSoundSampler('resonance', seed);
  const graphicsSampler = createGraphicsSampler('resonance', seed);
  const otherSampler = createGraphicsSampler('fluid', seed + 1);
  const snapshot = graphicsSampler(segment, 12.5);
  const fixedContrast = snapshot.graphics.fieldContrast;
  assert.notStrictEqual(otherSampler(segment, 16).graphics, snapshot.graphics);
  assert.equal(snapshot.graphics.fieldContrast, fixedContrast);
  assert.strictEqual(graphicsSampler(segment, 15).graphics, snapshot.graphics);
  const buf = {};
  sampler(segment, 12.5, buf);
  const expected = evaluateProfileMatrix('resonance', base, seed, 12.5);
  assert.equal(buf.frequency, expected.audio.baseFrequencyHz);
  assert.equal(buf.envelopeAttackSec, expected.audio.envelopeAttackSec);
  assert.notEqual(buf.frequency, evaluateProfileMatrix('resonance', base, seed + 1, 12.5).audio.baseFrequencyHz);
});

test('Каждая акустическая цель матрицы изменяет сигнал реального DSP', async () => {
  const { base, initialTrajectory, probePlan } = await prototypeModule;
  let Processor;
  globalThis.sampleRate = 48000;
  globalThis.currentFrame = 0;
  globalThis.AudioWorkletProcessor = class {
    port = { postMessage() {} };
  };
  globalThis.registerProcessor = (_name, implementation) => { Processor = implementation; };
  try {
    await import('../../examples/profile-prototype/oscillator.js');
    const seed = probePlan.spatialSeed;
    const options = { initial: initialTrajectory(seed, { ...base, variation: 0 }), epoch: 0, profile: 'resonance', seed };
    function render(target, value) {
      globalThis.currentFrame = 0;
      const processor = new Processor({ processorOptions: options });
      const sample = processor.richSampler;
      if (target) {
        processor.richSampler = (segment, time, controls) => {
          sample(segment, time, controls);
          controls[target] = value;
        };
      }
      const inputs = [];
      const left = new Float32Array(128);
      const right = new Float32Array(128);
      const output = [[left, right]];
      const waveform = new Float32Array(240 * 128);
      for (let block = 0; block < 240; block += 1) {
        assert.ok(processor.process(inputs, output), 'DSP завершил работу до конца теста');
        waveform.set(left, block * 128);
        globalThis.currentFrame += 128;
      }
      return waveform;
    }
    const reference = render();
    assert.ok(reference.some((sample) => Math.abs(sample) > 0.001), 'Исходный сигнал должен быть слышимым');
    for (const [target, sample] of Object.entries({ frequency: 190, gain: 0.08, harmonicRichness: 0.22,
      harmonicSpread: 0.85, filterCutoffHz: 300, filterResonance: 0.82, textureNoiseGain: 0.32,
      envelopeAttackSec: 1.10, envelopeReleaseSec: 1.80, pulseDepth: 0.76, stereoWidth: 0.95, reverbMix: 0.85 })) {
      const waveform = render(target, sample);
      assert.ok(waveform.some((value, index) => Math.abs(value - reference[index]) > 1e-6),
        `${target}: изменение цели должно отражаться на выходных сэмплах DSP`);
    }
  } finally {
    delete globalThis.sampleRate;
    delete globalThis.currentFrame;
    delete globalThis.AudioWorkletProcessor;
    delete globalThis.registerProcessor;
  }
});
