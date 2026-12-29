const assert = require('node:assert/strict');
const test = require('node:test');
const { performance } = require('node:perf_hooks');

const {
  AUDIO_INSTRUMENT_IDS,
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
  createQualityController,
  isTrustedShaderProgram,
} = require('./.generated/graphics/src/index.js');
const { createProfileRegistry, evaluateProfileMatrix } = require('./.generated/profiles/src/index.js');
const { evaluateSceneAt } = require('./.generated/scenes/src/index.js');
const { createPublicEngine } = require('./.generated/sdk/src/index.js');

const BASE_PARAMS = Object.freeze({
  energy: 0.62,
  valence: 0.72,
  tension: 0.22,
  warmth: 0.78,
  depth: 0.64,
  density: 0.58,
  organic: 0.74,
  motion: 0.52,
  complexity: 0.68,
  rhythm: 0.44,
  variation: 0.48,
});

function createMockAudioCtx() {
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
    state: 'suspended',
    async resume() { ctx.state = 'running'; },
    async suspend() { ctx.state = 'suspended'; },
    async close() { ctx.state = 'closed'; },
  };
  return ctx;
}

test('#11 производительность: 5000 непрерывных аудио-квантов всех 5 инструментов укладываются в бюджет кванта без NaN и клиппинга', () => {
  const quality = createAudioQualityController({ sampleRate: 48000 }).profile();
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  const quantumRealTimeMs = (128 / 48000) * 1000; // ≈ 2.667 мс

  const t0 = performance.now();
  let peak = 0;
  let totalBlocks = 0;

  for (const instrument of AUDIO_INSTRUMENT_IDS) {
    const proc = createSenseAudioProcessor(FOUNDATION_AUDIO_PROGRAM_ID, 48000, 1337, instrument);
    for (let b = 0; b < 1000; b += 1) {
      const ok = proc.processBlock(outL, outR, 128, BASE_PARAMS, quality, 0.8);
      assert.equal(ok, true, `ошибка синтеза блока ${b} для ${instrument}`);
      for (let i = 0; i < 128; i += 1) {
        const l = outL[i];
        const r = outR[i];
        assert.ok(Number.isFinite(l) && Number.isFinite(r), `обнаружен NaN/Infinity для ${instrument}`);
        const m = Math.max(Math.abs(l), Math.abs(r));
        if (m > peak) peak = m;
      }
      totalBlocks += 1;
    }
  }

  const elapsedMs = performance.now() - t0;
  const avgQuantumMs = elapsedMs / totalBlocks;
  assert.equal(totalBlocks, 5000);
  assert.ok(peak > 0.02 && peak <= AUDIO_LIMITS.limiterCeiling + 1e-4, `пик вне допустимого диапазона: ${peak}`);
  assert.ok(
    avgQuantumMs < quantumRealTimeMs * 0.5,
    `среднее время кванта (${avgQuantumMs.toFixed(4)} мс) превысило 50% от реального времени (${quantumRealTimeMs.toFixed(2)} мс)`,
  );
});

function createMockClock() {
  let t = 0;
  return {
    now: () => { t += 1; return t; },
    setTimeout: (cb, ms) => setTimeout(cb, ms),
    clearTimeout: (h) => clearTimeout(h),
  };
}

test('#11 стабильность и отсутствие утечек: 20 повторных циклов prepare → start → update×10 → pause → resume → stop → dispose', async () => {
  const registry = createProfileRegistry({
    graphics: isTrustedShaderProgram,
    audio: isTrustedAudioProgram,
  });
  registry.register({
    id: 'fluid',
    revision: 1,
    programs: {
      graphics: FOUNDATION_SHADER_ID,
      audio: FOUNDATION_AUDIO_PROGRAM_ID,
    },
    sample: () => ({ centerX: 0, centerY: 0, spread: 0.5, depth: 0.6, activity: 0.5, pulse: 0.4 }),
  });

  const t0 = performance.now();
  for (let cycle = 0; cycle < 20; cycle += 1) {
    let styleWrites = 0;
    let cleared = 0;
    const graphics = createCssFallbackBackend({
      surface: {
        setStyle() { styleWrites += 1; },
        clear() { cleared += 1; },
      },
      composition: {
        background: 'deep-bloom',
        motif: 'botanical-bloom',
        optics: 'paper-grain',
        motifCount: (cycle % 5) + 1,
      },
    });
    const audioCtx = createMockAudioCtx();
    const audio = createAudioBackend({
      context: audioCtx,
      instrument: AUDIO_INSTRUMENT_IDS[cycle % AUDIO_INSTRUMENT_IDS.length],
    });

    const created = createPublicEngine({ registry, graphics, audio, clock: createMockClock() });
    assert.equal(created.ok, true);
    const engine = created.value;

    const prep = await engine.prepare({
      version: 1,
      seed: 1000 + cycle,
      context: { version: 1, profile: 'fluid', parameters: BASE_PARAMS },
      composition: {
        background: 'deep-bloom',
        motif: 'botanical-bloom',
        optics: 'paper-grain',
        instrument: AUDIO_INSTRUMENT_IDS[cycle % AUDIO_INSTRUMENT_IDS.length],
        motifCount: (cycle % 5) + 1,
      },
    });
    assert.equal(prep.ok, true);
    assert.equal((await engine.start()).ok, true);

    for (let u = 0; u < 10; u += 1) {
      const ratio = u / 10;
      const upd = await engine.updateParameters({
        ...BASE_PARAMS,
        energy: 0.2 + ratio * 0.7,
        warmth: 0.1 + ratio * 0.8,
      });
      assert.equal(upd.ok, true);
    }

    assert.equal((await engine.pause()).ok, true);
    assert.equal((await engine.resume()).ok, true);
    assert.equal((await engine.stop()).ok, true);
    assert.equal((await engine.dispose()).ok, true);

    // Нулевые утечки после каждого цикла: эфемерное состояние очищено, контекст закрыт, поверхность очищена.
    assert.equal(engine.snapshot().scene, null);
    assert.equal(audioCtx.state, 'closed');
    assert.equal(audio.telemetry().activeNodes, 0);
    assert.equal(cleared >= 1, true);
    assert.ok(styleWrites >= 0);
  }

  const totalMs = performance.now() - t0;
  assert.ok(totalMs < 5000, `20 полных циклов жизненного цикла заняли слишком много времени: ${totalMs.toFixed(1)} мс`);
});

test('#11 бенчмарк 30-минутной шкалы и матрицы профилей + адаптивная деградация 60/30 FPS', () => {
  const scene = {
    version: 1,
    seed: 777,
    context: { version: 1, profile: 'fluid', parameters: BASE_PARAMS },
    timeline: [
      { atSeconds: 300, transitionSeconds: 120, easing: 'smoothstep', parameters: { energy: 0.85, warmth: 0.3 } },
      { atSeconds: 900, transitionSeconds: 180, easing: 'ease-in-out', parameters: { energy: 0.35, depth: 0.9 } },
      { atSeconds: 1500, transitionSeconds: 240, easing: 'linear', parameters: { energy: 0.7, warmth: 0.85 } },
    ],
  };

  // 1800 секунд (30 минут) с шагом 1 секунда: оценка сцены + матрицы профилей должна быть молниеносной.
  const t0 = performance.now();
  for (let sec = 0; sec <= 1800; sec += 1) {
    const p = evaluateSceneAt(scene, sec);
    const mat = evaluateProfileMatrix('fluid', p);
    for (const v of Object.values(mat.graphics)) assert.ok(Number.isFinite(v));
    for (const v of Object.values(mat.audio)) assert.ok(Number.isFinite(v));
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 300, `1801 срез 30-минутной шкалы занял ${elapsedMs.toFixed(2)} мс (лимит 300 мс)`);

  // Контроллер качества графики деградирует с 60 FPS до 30 FPS при устойчивой просадке кадров.
  const qCtrl = createQualityController({
    capabilities: { webgl2: true, maxTextureSize: 4096, maxFragmentUniformVectors: 512, devicePixelRatio: 2, reducedMotion: false },
    degradeAfterFrames: 3,
    recoverAfterFrames: 5,
  });
  assert.equal(qCtrl.profile().tier, 'high');
  for (let i = 0; i < 6; i += 1) qCtrl.recordFrameDuration(28);
  assert.ok(qCtrl.profile().tier === 'medium' || qCtrl.profile().tier === 'low');
  for (let i = 0; i < 6; i += 1) qCtrl.recordFrameDuration(42);
  assert.equal(qCtrl.profile().tier, 'low');
  assert.equal(qCtrl.profile().targetFps, 30);
});
