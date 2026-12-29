const assert = require('node:assert/strict');
const { test } = require('node:test');

const { createProfileRegistry } = require('./.generated/profiles/src/index.js');
const {
  SCENE_LIMITS,
  compareSceneSignatures,
  computeSceneStructuralSignature,
  createLayerStack,
  createSeededRng,
  createVisualEffects,
  createVisualTheme,
  evaluateSceneAt,
  exportScene,
  importScene,
  migrateScene,
  utf8ByteLength,
  validateLayerStack,
  validateScene,
  validateVisualEffects,
  validateVisualTheme,
} = require('./.generated/scenes/src/index.js');
const { createPublicEngine } = require('./.generated/sdk/src/index.js');

function baseParams(overrides = {}) {
  return {
    energy: 0.3,
    valence: 0.55,
    tension: 0.25,
    warmth: 0.65,
    depth: 0.6,
    density: 0.5,
    organic: 0.55,
    motion: 0.45,
    complexity: 0.5,
    rhythm: 0.4,
    variation: 0.2,
    ...overrides,
  };
}

function validScene(overrides = {}) {
  return {
    version: 1,
    seed: 123456789,
    context: {
      version: 1,
      profile: 'fluid',
      parameters: baseParams(),
    },
    timeline: [
      {
        atSeconds: 10,
        transitionSeconds: 20,
        easing: 'linear',
        parameters: { energy: 0.7, motion: 0.8 },
      },
      {
        atSeconds: 40,
        transitionSeconds: 10,
        easing: 'smoothstep',
        parameters: { energy: 0.2, warmth: 0.9 },
      },
      {
        atSeconds: 60,
        transitionSeconds: 20,
        easing: 'ease-in-out',
        parameters: { tension: 0.85 },
      },
    ],
    ...overrides,
  };
}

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
  };
}

function createMockEnv() {
  const registry = createProfileRegistry({
    graphics: (id) => id === 'scene.g',
    audio: (id) => id === 'scene.a',
  });
  registry.register({
    id: 'fluid',
    revision: 1,
    programs: { graphics: 'scene.g', audio: 'scene.a' },
    sample: () => ({ centerX: 0, centerY: 0, spread: 0.5, depth: 0.5, activity: 0.5, pulse: 0.5 }),
  });

  const graphics = {
    async prepare() {
      return {
        ok: true,
        value: {
          output: 'graphics',
          async arm(start, ctx) {
            return { ok: true, value: { output: 'graphics', scope: ctx.scope, firstAudioFrame: start.firstAudioFrame } };
          },
          async stageParameters(update, ctx) {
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
          anchor() { return { ok: true, value: { frame: 0, sampleRate: 48000, monotonicMilliseconds: 0 } }; },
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
  return { registry, graphics, audio, clock: createFakeClock() };
}

test('Валидация SceneV1: границы seed, timeline, заморозка и отделение от технических настроек и ПДн', () => {
  const input = validScene({ seed: 0 });
  const res = validateScene(input);
  assert.equal(res.ok, true);
  assert.equal(res.value.seed, 0);
  assert.ok(Object.isFrozen(res.value));
  assert.ok(Object.isFrozen(res.value.timeline));
  assert.ok(Object.isFrozen(res.value.timeline[0]));
  assert.ok(Object.isFrozen(res.value.timeline[0].parameters));

  // Максимальный 32-битный unsigned seed допустим, а -1, 0x100000000 и дробные — нет.
  assert.equal(validateScene(validScene({ seed: 0xFFFFFFFF })).ok, true);
  assert.equal(validateScene(validScene({ seed: -1 })).ok, false);
  assert.equal(validateScene(validScene({ seed: 0x100000000 })).ok, false);
  assert.equal(validateScene(validScene({ seed: 12.5 })).ok, false);

  // Сцена без timeline по-прежнему валидна (обратная совместимость).
  const withoutTimeline = validScene();
  delete withoutTimeline.timeline;
  assert.equal(validateScene(withoutTimeline).ok, true);

  // Технические настройки и ПДн запрещены на любом уровне.
  assert.equal(validateScene({ ...validScene(), volume: 0.5 }).ok, false);
  assert.equal(validateScene({ ...validScene(), quality: 'high' }).ok, false);
  assert.equal(validateScene({ ...validScene(), userId: 'u-123' }).ok, false);
  assert.equal(validateScene({ ...validScene(), author: 'Makar' }).ok, false);

  // Перекрытие переходов и нарушение порядка atSeconds отклоняются.
  assert.equal(validateScene(validScene({
    timeline: [
      { atSeconds: 10, transitionSeconds: 20, easing: 'linear', parameters: { energy: 0.5 } },
      { atSeconds: 25, transitionSeconds: 5, easing: 'linear', parameters: { energy: 0.6 } },
    ],
  })).ok, false);

  // Превышение лимита maxKeyframes (> 64) и maxDurationSeconds (> 1800) отклоняется.
  const tooMany = [];
  for (let i = 0; i < SCENE_LIMITS.maxKeyframes + 1; i += 1) {
    tooMany.push({ atSeconds: (i + 1) * 5, transitionSeconds: 1, easing: 'linear', parameters: { energy: 0.5 } });
  }
  assert.equal(validateScene(validScene({ timeline: tooMany })).ok, false);
  assert.equal(validateScene(validScene({
    timeline: [{ atSeconds: 1700, transitionSeconds: 200, easing: 'linear', parameters: { energy: 0.5 } }],
  })).ok, false);

  // Пустой объект parameters в ключевом кадре и посторонние ключи отклоняются.
  assert.equal(validateScene(validScene({
    timeline: [{ atSeconds: 10, transitionSeconds: 5, easing: 'linear', parameters: {} }],
  })).ok, false);
  assert.equal(validateScene(validScene({
    timeline: [{ atSeconds: 10, transitionSeconds: 5, easing: 'linear', parameters: { volume: 0.5 } }],
  })).ok, false);
});

test('Версионирование и миграции сцены: v0 -> v1, отказ на будущих и некорректных версиях', () => {
  const legacyV0 = {
    version: 0,
    seed: 99,
    profile: 'resonance',
    parameters: baseParams({ energy: 0.8 }),
  };
  const migrated = migrateScene(legacyV0);
  assert.equal(migrated.ok, true);
  assert.equal(migrated.value.version, 1);
  assert.equal(migrated.value.seed, 99);
  assert.equal(migrated.value.context.version, 1);
  assert.equal(migrated.value.context.profile, 'resonance');
  assert.equal(migrated.value.context.parameters.energy, 0.8);

  // Посторонние поля / ПДн в legacy v0 тоже отклоняются.
  assert.equal(migrateScene({ ...legacyV0, email: 'a@b.c' }).ok, false);

  // Неизвестная будущая версия -> unsupported-version.
  assert.deepEqual(migrateScene({ version: 2, seed: 1 }), {
    ok: false,
    error: { code: 'unsupported-version', path: '$.version', version: 2 },
  });

  // Некорректная версия -> invalid-version.
  assert.deepEqual(migrateScene({ version: -1 }), {
    ok: false,
    error: { code: 'invalid-input', path: '$.version', reason: 'invalid-version' },
  });
});

test('Каноническая сериализация, десериализация и защита от повреждённых/вредоносных конфигураций', () => {
  const scene = validScene();
  const exported1 = exportScene(scene);
  assert.equal(exported1.ok, true);

  const imported = importScene(exported1.value);
  assert.equal(imported.ok, true);
  assert.ok(Object.isFrozen(imported.value));

  // Повторный экспорт даёт побайтово идентичный канонический JSON.
  const exported2 = exportScene(imported.value);
  assert.equal(exported2.ok, true);
  assert.equal(exported2.value, exported1.value);

  // Импорт legacy v0 через JSON автоматически мигрирует в v1.
  const legacyJson = JSON.stringify({
    version: 0,
    seed: 7,
    profile: 'organic',
    parameters: baseParams(),
  });
  const importedLegacy = importScene(legacyJson);
  assert.equal(importedLegacy.ok, true);
  assert.equal(importedLegacy.value.version, 1);
  assert.equal(importedLegacy.value.context.profile, 'organic');

  // Повреждённый JSON, пустая строка, не-строка и превышение maxSerializedBytes (> 16 КБ) отклоняются.
  assert.equal(importScene('{ broken json').ok, false);
  assert.equal(importScene('').ok, false);
  assert.equal(importScene(123).ok, false);
  const oversized = ' '.repeat(SCENE_LIMITS.maxSerializedBytes + 1);
  assert.equal(utf8ByteLength(oversized) > SCENE_LIMITS.maxSerializedBytes, true);
  assert.equal(importScene(oversized).ok, false);

  // Prototype pollution через __proto__ и constructor в JSON отклоняются.
  assert.equal(importScene('{"__proto__":{"polluted":true},"version":1}').ok, false);
  assert.equal(importScene('{"constructor":{"prototype":{"x":1}},"version":1}').ok, false);

  // Геттер на входном объекте при exportScene отклоняется без вызова.
  let getterCalled = false;
  const evilScene = validScene();
  Object.defineProperty(evilScene, 'seed', {
    enumerable: true,
    get() { getterCalled = true; return 1; },
  });
  assert.equal(exportScene(evilScene).ok, false);
  assert.equal(getterCalled, false);
});

test('Воспроизводимость математической структуры: evaluateSceneAt, seeded PRNG и сигнатура структуры', () => {
  const scene = validateScene(validScene()).value;

  // Проверяем точные значения на линейном, smoothstep и ease-in-out участках.
  assert.equal(evaluateSceneAt(scene, 0).energy, 0.3);
  assert.equal(evaluateSceneAt(scene, 10).energy, 0.3);
  assert.ok(Math.abs(evaluateSceneAt(scene, 20).energy - 0.5) < 1e-12); // середина linear 0.3 -> 0.7
  assert.equal(evaluateSceneAt(scene, 30).energy, 0.7);
  assert.ok(Math.abs(evaluateSceneAt(scene, 45).energy - 0.45) < 1e-12); // середина smoothstep 0.7 -> 0.2
  assert.equal(evaluateSceneAt(scene, 50).energy, 0.2);
  assert.ok(Math.abs(evaluateSceneAt(scene, 70).tension - 0.55) < 1e-12); // середина ease-in-out 0.25 -> 0.85
  assert.equal(evaluateSceneAt(scene, 100).tension, 0.85);

  // Детерминированный PRNG воспроизводим по seed и чувствителен к изменению seed.
  const rngA = createSeededRng(4242);
  const rngB = createSeededRng(4242);
  const rngC = createSeededRng(4243);
  for (let i = 0; i < 16; i += 1) {
    assert.equal(rngA(), rngB());
  }
  assert.notEqual(createSeededRng(4242)(), rngC());

  // Экспорт -> импорт даёт идентичную структурную сигнатуру в пределах погрешности 1e-9.
  const exported = exportScene(scene).value;
  const restored = importScene(exported).value;
  const sigA = computeSceneStructuralSignature(scene);
  const sigB = computeSceneStructuralSignature(restored);
  assert.equal(compareSceneSignatures(sigA, sigB, 1e-9), true);

  // Изменение seed меняет сигнатуру.
  const diffSeedScene = validateScene(validScene({ seed: 123456790 })).value;
  assert.equal(compareSceneSignatures(sigA, computeSceneStructuralSignature(diffSeedScene), 1e-6), false);
});

test('Интеграция с PublicEngine: загрузка сцены с timeline, явный экспорт и эфемерность при dispose', async () => {
  const env = createMockEnv();
  const created = createPublicEngine(env);
  assert.equal(created.ok, true);
  const engine = created.value;

  // До prepare() экспорт возвращает invalid-state (сцены нет).
  assert.deepEqual(engine.exportScene(), { ok: false, error: { code: 'invalid-state' } });

  const scene = validScene();
  assert.deepEqual(await engine.prepare(scene), { ok: true, value: undefined });
  assert.deepEqual(await engine.start(), { ok: true, value: undefined });

  // Явный экспорт декларативной конфигурации + seed из активной сессии.
  const exported = engine.exportScene();
  assert.equal(exported.ok, true);
  const restored = importScene(exported.value);
  assert.equal(restored.ok, true);
  assert.equal(restored.value.timeline.length, 3);
  assert.equal(restored.value.seed, scene.seed);

  // Эфемерность: после dispose временное состояние освобождено, scene === null, экспорт недоступен.
  assert.deepEqual(await engine.dispose(), { ok: true, value: undefined });
  assert.equal(engine.snapshot().scene, null);
  assert.deepEqual(engine.exportScene(), { ok: false, error: { code: 'invalid-state' } });
});

test('Композиция конструктора SceneCompositionV1: валидация, экспорт/импорт, сигнатура и негативные сценарии', () => {
  const {
    BACKGROUND_LAYER_IDS,
    MOTIF_LAYER_IDS,
    OPTICS_LAYER_IDS,
    INSTRUMENT_IDS,
    validateSceneComposition,
  } = require('./.generated/scenes/src/index.js');

  assert.equal(BACKGROUND_LAYER_IDS.length, 4);
  assert.equal(MOTIF_LAYER_IDS.length, 5);
  assert.equal(OPTICS_LAYER_IDS.length, 4);
  assert.equal(INSTRUMENT_IDS.length, 5);

  const comp = {
    background: 'mist-field',
    motif: 'optical-mist',
    optics: 'frosted-bloom',
    instrument: 'singing-bowl',
    motifCount: 3,
  };
  const validComp = validateSceneComposition(comp);
  assert.equal(validComp.ok, true);
  assert.equal(Object.isFrozen(validComp.value), true);
  assert.equal(validComp.value.motifCount, 3);
  assert.equal(validateSceneComposition({ ...comp, motifCount: 0 }).ok, false);
  assert.equal(validateSceneComposition({ ...comp, motifCount: 6 }).ok, false);
  assert.equal(validateSceneComposition({ ...comp, motifCount: 2.5 }).ok, false);

  // Сцена с composition проходит строгую валидацию, экспортируется и импортируется без потерь.
  const sceneWithComp = validScene({ composition: comp });
  const checked = validateScene(sceneWithComp);
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.value.composition, comp);

  const exported = exportScene(sceneWithComp);
  assert.equal(exported.ok, true);
  const restored = importScene(exported.value);
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.value.composition, comp);

  // Изменение любого слоя композиции меняет структурную сигнатуру сцены.
  const sigA = computeSceneStructuralSignature(checked.value);
  const otherScene = validateScene(validScene({
    composition: { ...comp, instrument: 'kalimba-water' },
  })).value;
  const sigB = computeSceneStructuralSignature(otherScene);
  assert.equal(compareSceneSignatures(sigA, sigB, 1e-6), false);

  // Негативные сценарии: неизвестный инструмент/мотив/постороннее поле/аксессор отклоняются.
  assert.equal(validateSceneComposition({ ...comp, instrument: 'dubstep-bass' }).ok, false);
  assert.equal(validateSceneComposition({ ...comp, motif: 'custom-glsl' }).ok, false);
  assert.equal(validateSceneComposition({ ...comp, extra: true }).ok, false);
  const badGetter = { ...comp };
  let called = false;
  Object.defineProperty(badGetter, 'background', {
    enumerable: true,
    get() { called = true; return 'silk-veil'; },
  });
  assert.equal(validateScene(validScene({ composition: badGetter })).ok, false);
  assert.equal(called, false);
});

test('Кастомные темы VisualThemeV1: createVisualTheme (hex + RGB), сериализация в SceneV1 и негативные кейсы', () => {
  const created = createVisualTheme({
    name: 'Terracotta Dawn',
    surface: '#FBF5EE',
    primary: '#D95D39',
    secondary: '#F1A208',
    highlight: '#FFF8E7',
    shadow: [0.18, 0.08, 0.06],
    grain: 0.42,
    contrast: 0.72,
  });
  assert.equal(created.ok, true);
  assert.equal(created.value.version, 1);
  assert.equal(created.value.name, 'Terracotta Dawn');
  assert.ok(Math.abs(created.value.primary[0] - 0xD9 / 255) < 1e-6);
  assert.equal(Object.isFrozen(created.value), true);
  assert.equal(Object.isFrozen(created.value.primary), true);

  // Кастомная тема сохраняется в SceneV1.composition.theme и переживает exportScene -> importScene.
  const sceneWithTheme = validScene({
    composition: {
      background: 'silk-veil',
      motif: 'pastel-smoke',
      optics: 'paper-grain',
      instrument: 'felt-piano',
      motifCount: 2,
      theme: created.value,
    },
  });
  const exported = exportScene(sceneWithTheme);
  assert.equal(exported.ok, true);
  const restored = importScene(exported.value);
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.value.composition.theme, created.value);

  // Негативные сценарии: невалидный hex, выход за [0, 1], NaN, управляющие символы в имени, лишние поля, геттер.
  assert.equal(createVisualTheme({
    surface: 'javascript:alert(1)',
    primary: '#000',
    secondary: '#111',
    highlight: '#fff',
    shadow: '#222',
  }).ok, false);
  assert.equal(createVisualTheme({
    surface: [1.2, 0, 0],
    primary: '#000',
    secondary: '#111',
    highlight: '#fff',
    shadow: '#222',
  }).ok, false);
  assert.equal(createVisualTheme({
    surface: [Number.NaN, 0, 0],
    primary: '#000',
    secondary: '#111',
    highlight: '#fff',
    shadow: '#222',
  }).ok, false);
  assert.equal(createVisualTheme({
    name: 'bad\u0000name',
    surface: '#fff',
    primary: '#000',
    secondary: '#111',
    highlight: '#fff',
    shadow: '#222',
  }).ok, false);
  assert.equal(validateVisualTheme({ ...created.value, injected: 'glsl' }).ok, false);

  let getterTriggered = false;
  const evilTheme = { ...created.value };
  Object.defineProperty(evilTheme, 'primary', {
    enumerable: true,
    get() { getterTriggered = true; return [0, 0, 0]; },
  });
  assert.equal(validateVisualTheme(evilTheme).ok, false);
  assert.equal(getterTriggered, false);
});

test('Система слоёв LayerStackV1 и эффекты VisualEffectsV1: фабрики, сериализация в SceneV1 и негативные кейсы', () => {
  const effects = createVisualEffects({
    grain: 0.62,
    bloom: 0.48,
    soften: 0.55,
    glass: 0.25,
    starlight: 0.40,
    vignette: 0.18,
    colorBlend: 0.78,
  });
  assert.equal(effects.ok, true);
  assert.equal(Object.isFrozen(effects.value), true);

  const stack = createLayerStack([
    { kind: 'gradient', colorA: '#245EC4', colorB: '#8EBDF2', scaleY: 1.2 },
    { kind: 'shape', shape: 'stem', x: -0.05, y: -0.08, scaleX: 0.08, scaleY: 0.55, blur: 0.6, colorA: '#3A7D34', colorB: '#85B874' },
    { kind: 'shape', shape: 'petal', x: 0.02, y: 0.08, scaleX: 0.28, scaleY: 0.36, blur: 0.65, glow: 0.7, symmetry: 5, colorA: '#FF6B2B', colorB: '#FFE8DE' },
    { kind: 'ribbon', x: 0, y: -0.1, scaleX: 0.9, scaleY: 0.18, blur: 0.5, glow: 0.6, colorA: '#C7F2E8', colorB: '#FF8A65', opacity: 0.8 },
  ]);
  assert.equal(stack.ok, true);
  assert.equal(stack.value.layers.length, 4);
  assert.equal(Object.isFrozen(stack.value.layers), true);

  // Круговой экспорт -> импорт сохраняет и layers, и effects.
  const scene = validScene({
    composition: {
      background: 'silk-veil',
      motif: 'none',
      optics: 'paper-grain',
      instrument: 'felt-piano',
      effects: effects.value,
      layers: stack.value,
    },
  });
  const exported = exportScene(scene);
  assert.equal(exported.ok, true);
  const restored = importScene(exported.value);
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.value.composition.effects, effects.value);
  assert.deepEqual(restored.value.composition.layers, stack.value);

  // Негативные кейсы: 0 слоёв, >8 слоёв, невалидный shape, symmetry > 12, NaN в эффектах, лишние поля.
  assert.equal(createLayerStack([]).ok, false);
  assert.equal(createLayerStack(Array.from({ length: 9 }, () => ({ kind: 'glow', colorA: '#fff' }))).ok, false);
  assert.equal(createLayerStack([{ kind: 'shape', shape: 'triangle-hack', colorA: '#fff' }]).ok, false);
  assert.equal(createLayerStack([{ kind: 'shape', shape: 'petal', symmetry: 99, colorA: '#fff' }]).ok, false);
  assert.equal(createVisualEffects({ glass: 1.5 }).ok, false);
  assert.equal(createVisualEffects({ bloom: Number.NaN }).ok, false);
  assert.equal(validateVisualEffects({ ...effects.value, extra: 1 }).ok, false);
  assert.equal(validateLayerStack({ version: 1, layers: [] }).ok, false);
});
