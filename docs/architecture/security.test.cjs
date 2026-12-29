const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  AUDIO_LIMITS,
  FOUNDATION_AUDIO_PROGRAM_ID,
  createAudioBackend,
  createAudioQualityController,
  createSenseAudioProcessor,
  isTrustedAudioProgram,
} = require('./.generated/audio/src/index.js');
const {
  FOUNDATION_SHADER_ID,
  createCssFallbackBackend,
  isTrustedShaderProgram,
} = require('./.generated/graphics/src/index.js');
const {
  SCENE_LIMITS,
  importScene,
  validateScene,
  validateSceneComposition,
} = require('./.generated/scenes/src/index.js');
const { createProfileRegistry } = require('./.generated/profiles/src/index.js');
const { createPublicEngine } = require('./.generated/sdk/src/index.js');

const REPO_ROOT = path.resolve(__dirname, '../..');

function walkTsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

test('#13 fuzz-аудит границ SDK и сцен: prototype pollution, прокси, геттеры, переполнение лимитов и вредоносные типы', async () => {
  const maliciousInputs = [
    null,
    undefined,
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '',
    '{"__proto__":{"isAdmin":true},"version":1}',
    '{"constructor":{"prototype":{"polluted":1}},"version":1}',
    '{"version":1,"seed":1,"context":{"version":1,"profile":"fluid","parameters":{}},"__proto__":{}}',
    '['.repeat(200) + ']'.repeat(200),
    ' '.repeat(SCENE_LIMITS.maxSerializedBytes + 64),
    [],
    () => {},
    Symbol('evil'),
    new Date(),
    new Map(),
    Object.create({ inherited: 1 }),
  ];

  // Проверяем, что importScene и validateScene никогда не бросают исключений и отклоняют все вредоносные входы.
  for (const payload of maliciousInputs) {
    const imp = importScene(payload);
    assert.equal(imp.ok, false, 'importScene обязан отклонить вредоносный вход');
    const val = validateScene(payload);
    assert.equal(val.ok, false, 'validateScene обязан отклонить вредоносный вход');
  }

  // Геттеры и Proxy, бросающие исключения при обращении, отклоняются без неперехваченных ошибок.
  let trapTriggered = false;
  const evilProxy = new Proxy({}, {
    getOwnPropertyDescriptor() { trapTriggered = true; throw new Error('proxy descriptor explosion'); },
    ownKeys() { trapTriggered = true; throw new Error('proxy trap explosion'); },
    get() { trapTriggered = true; throw new Error('proxy get explosion'); },
  });
  assert.equal(validateScene(evilProxy).ok, false);
  assert.equal(trapTriggered, true);

  // Невалидные значения композиции (инъекция шейдера/инструмента, NaN/Infinity/отрицательный motifCount).
  const badCompositions = [
    { background: 'silk-veil', motif: 'none', optics: 'paper-grain', instrument: 'felt-piano', motifCount: 0 },
    { background: 'silk-veil', motif: 'none', optics: 'paper-grain', instrument: 'felt-piano', motifCount: 6 },
    { background: 'silk-veil', motif: 'none', optics: 'paper-grain', instrument: 'felt-piano', motifCount: Number.NaN },
    { background: 'silk-veil', motif: 'none', optics: 'paper-grain', instrument: 'felt-piano', motifCount: 2.5 },
    { background: 'silk-veil', motif: '<script>alert(1)</script>', optics: 'paper-grain', instrument: 'felt-piano' },
    { background: 'silk-veil', motif: 'none', optics: 'paper-grain', instrument: 'eval(1)' },
  ];
  for (const comp of badCompositions) {
    assert.equal(validateSceneComposition(comp).ok, false);
  }

  // Проверяем, что Object.prototype не был загрязнён после всех тестов.
  assert.equal(({}).isAdmin, undefined);
  assert.equal(({}).polluted, undefined);
});

test('#13 изоляция графики и звука: белый список программ, отказ от произвольного кода и fail-safe при NaN/перегрузке', async () => {
  // Белые списки отклоняют любые недоверенные программы.
  assert.equal(isTrustedShaderProgram(FOUNDATION_SHADER_ID), true);
  assert.equal(isTrustedShaderProgram('custom.untrusted.glsl'), false);
  assert.equal(isTrustedShaderProgram('__proto__'), false);
  assert.equal(isTrustedAudioProgram(FOUNDATION_AUDIO_PROGRAM_ID), true);
  assert.equal(isTrustedAudioProgram('custom.untrusted.worklet'), false);
  assert.equal(isTrustedAudioProgram('constructor'), false);

  // Недоверенный инструмент и некорректный viewport не мутируют состояние backend.
  const graphics = createCssFallbackBackend({ surface: { setStyle() {}, clear() {} } });
  assert.equal(graphics.setComposition({ motif: 'evil-shader' }).ok, false);
  assert.equal(graphics.setViewport(-100, 500).ok, false);
  assert.equal(graphics.setViewport(999999, 500).ok, false);

  const audio = createAudioBackend({
    context: {
      sampleRate: 48000,
      currentTime: 0,
      state: 'suspended',
      async resume() {},
      async suspend() {},
      async close() {},
    },
  });
  assert.equal(audio.setInstrument('evil-synth').ok, false);

  // Экстремальные/неконечные параметры в DSP не приводят к NaN, клиппингу или резкому скачку амплитуды.
  const proc = createSenseAudioProcessor(FOUNDATION_AUDIO_PROGRAM_ID, 48000, 42);
  const quality = createAudioQualityController({ sampleRate: 48000 }).profile();
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  const hostileParams = {
    energy: Number.NaN,
    valence: Number.POSITIVE_INFINITY,
    tension: -999,
    warmth: 999,
    depth: Number.NEGATIVE_INFINITY,
    density: Number.NaN,
    organic: 1e30,
    motion: -1e30,
    complexity: Number.NaN,
    rhythm: Number.POSITIVE_INFINITY,
    variation: Number.NaN,
  };
  proc.processBlock(outL, outR, 128, hostileParams, quality, 100);
  for (let i = 0; i < 128; i += 1) {
    assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
    assert.ok(Math.abs(outL[i]) <= AUDIO_LIMITS.limiterCeiling + 1e-4);
    assert.ok(Math.abs(outR[i]) <= AUDIO_LIMITS.limiterCeiling + 1e-4);
  }
});

test('#13 статический аудит безопасности: 0 runtime-зависимостей, отсутствие опасных API и соблюдение политики NIST PQC (ADR-0003)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined, 'корневой пакет @edinstvo/sense не должен иметь runtime dependencies');

  const forbiddenPatterns = [
    { name: 'eval()', re: /\beval\s*\(/ },
    { name: 'new Function()', re: /\bnew\s+Function\s*\(/ },
    { name: 'innerHTML', re: /\.innerHTML\b/ },
    { name: 'document.write', re: /\bdocument\.write\s*\(/ },
    { name: 'network fetch/XHR', re: /\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/ },
    { name: 'persistent storage (localStorage/indexedDB)', re: /\b(?:localStorage|sessionStorage|indexedDB)\b/ },
    { name: 'классическая не-PQC криптография (WebCrypto/node:crypto)', re: /\b(?:crypto\.subtle|node:crypto)\b/ },
  ];

  const files = walkTsFiles(path.join(REPO_ROOT, 'packages'));
  assert.ok(files.length >= 25, `ожидалось >= 25 исходных файлов в packages/, найдено ${files.length}`);

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    for (const rule of forbiddenPatterns) {
      assert.equal(
        rule.re.test(src),
        false,
        `статический аудит безопасности: обнаружен запрещённый паттерн "${rule.name}" в ${rel}`,
      );
    }
  }
});

test('#13 эфемерность сессий и нарушение последовательности команд в PublicEngine', async () => {
  const registry = createProfileRegistry({
    graphics: isTrustedShaderProgram,
    audio: isTrustedAudioProgram,
  });
  registry.register({
    id: 'fluid',
    revision: 1,
    programs: { graphics: FOUNDATION_SHADER_ID, audio: FOUNDATION_AUDIO_PROGRAM_ID },
    sample: () => ({ centerX: 0, centerY: 0, spread: 0.5, depth: 0.5, activity: 0.5, pulse: 0.5 }),
  });

  let now = 0;
  const engine = createPublicEngine({
    registry,
    graphics: createCssFallbackBackend({ surface: { setStyle() {}, clear() {} } }),
    audio: createAudioBackend({
      context: {
        sampleRate: 48000,
        currentTime: 0,
        state: 'suspended',
        async resume() {},
        async suspend() {},
        async close() {},
      },
    }),
    clock: {
      now: () => { now += 1; return now; },
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (h) => clearTimeout(h),
    },
  }).value;

  // Нарушение порядка команд до prepare(): start/pause/resume/stop/updateParameters/exportScene безопасно отклоняются.
  assert.equal((await engine.start()).ok, false);
  assert.equal((await engine.pause()).ok, false);
  assert.equal((await engine.resume()).ok, false);
  assert.equal((await engine.stop()).ok, false);
  assert.equal((await engine.updateParameters({})).ok, false);
  assert.equal(engine.exportScene().ok, false);

  // После dispose() повторные команды запрещены, эфемерное состояние отсутствует.
  assert.equal((await engine.dispose()).ok, true);
  assert.equal(engine.snapshot().state, 'disposed');
  assert.equal(engine.snapshot().scene, null);
  assert.equal((await engine.prepare({ version: 1, seed: 1 })).ok, false);
});
