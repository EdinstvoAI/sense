const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  FOUNDATION_SHADER_ID,
  GRAPHICS_LIMITS,
  createGraphicsBackend,
  createQualityController,
  createResourceManager,
  createShaderManager,
  isTrustedShaderProgram,
  probeGraphicsCapabilities,
} = require('./.generated/graphics/src/index.js');
const { createProfileRegistry } = require('./.generated/profiles/src/index.js');
const { createPublicEngine, createVisualTheme } = require('./.generated/sdk/src/index.js');

function createMockWebGL2(overrides = {}) {
  let lost = false;
  let nextId = 1;
  const stats = {
    shadersCreated: 0,
    shadersDeleted: 0,
    programsCreated: 0,
    programsDeleted: 0,
    buffersCreated: 0,
    buffersDeleted: 0,
    texturesCreated: 0,
    texturesDeleted: 0,
    vaosCreated: 0,
    vaosDeleted: 0,
    drawArraysCalls: 0,
    lastUniforms: {},
    lastViewport: null,
  };

  const gl = {
    VERTEX_SHADER: 0x8B31,
    FRAGMENT_SHADER: 0x8B30,
    COMPILE_STATUS: 0x8B81,
    LINK_STATUS: 0x8B82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88E4,
    FLOAT: 0x1406,
    TRIANGLES: 0x0004,
    COLOR_BUFFER_BIT: 0x4000,
    TEXTURE_2D: 0x0DE1,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    MAX_TEXTURE_SIZE: 0x0D33,
    MAX_FRAGMENT_UNIFORM_VECTORS: 0x8DFD,

    createShader(type) {
      stats.shadersCreated += 1;
      return { id: nextId++, type };
    },
    shaderSource() {},
    compileShader() {},
    getShaderParameter(shader) {
      if (overrides.failFragmentCompile && shader.type === 0x8B30) return false;
      return true;
    },
    getShaderInfoLog() { return ''; },
    deleteShader() { stats.shadersDeleted += 1; },

    createProgram() {
      stats.programsCreated += 1;
      return { id: nextId++ };
    },
    attachShader() {},
    linkProgram() {},
    getProgramParameter() {
      if (overrides.failProgramLink) return false;
      return true;
    },
    getProgramInfoLog() { return ''; },
    deleteProgram() { stats.programsDeleted += 1; },
    useProgram() {},

    getUniformLocation(_program, name) { return { name }; },
    uniform1f(loc, v0) { if (loc) stats.lastUniforms[loc.name] = v0; },
    uniform2f(loc, v0, v1) { if (loc) stats.lastUniforms[loc.name] = [v0, v1]; },
    uniform4f(loc, v0, v1, v2, v3) { if (loc) stats.lastUniforms[loc.name] = [v0, v1, v2, v3]; },

    createBuffer() { stats.buffersCreated += 1; return { id: nextId++ }; },
    bindBuffer() {},
    bufferData() {},
    deleteBuffer() { stats.buffersDeleted += 1; },

    createTexture() { stats.texturesCreated += 1; return { id: nextId++ }; },
    bindTexture() {},
    deleteTexture() { stats.texturesDeleted += 1; },

    createVertexArray() { stats.vaosCreated += 1; return { id: nextId++ }; },
    bindVertexArray() {},
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    deleteVertexArray() { stats.vaosDeleted += 1; },

    viewport(x, y, w, h) { stats.lastViewport = { x, y, w, h }; },
    clearColor() {},
    clear() {},
    drawArrays() { stats.drawArraysCalls += 1; },
    isContextLost() { return lost; },
    getParameter(pname) {
      if (pname === 0x0D33) return overrides.maxTextureSize ?? 4096;
      if (pname === 0x8DFD) return overrides.maxFragmentUniformVectors ?? 256;
      return 0;
    },
  };

  return {
    gl,
    stats,
    setLost(value) { lost = value; },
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

function createParams(energy = 0.4) {
  return {
    energy,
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
  };
}

function createScene(energy = 0.4) {
  return {
    version: 1,
    seed: 2026,
    context: { version: 1, profile: 'fluid', parameters: createParams(energy) },
  };
}

test('Менеджер шейдеров: белый список доверенных программ, очистка при ошибках и полное освобождение', () => {
  assert.equal(isTrustedShaderProgram(FOUNDATION_SHADER_ID), true);
  assert.equal(isTrustedShaderProgram('evil.untrusted.glsl'), false);

  const mock = createMockWebGL2();
  const manager = createShaderManager(mock.gl);

  // Недоверенный programId отклоняется без создания GPU-объектов.
  const denied = manager.precompile('evil.untrusted.glsl');
  assert.deepEqual(denied, {
    ok: false,
    error: { code: 'profile-program-unavailable', output: 'graphics', programId: 'evil.untrusted.glsl' },
  });
  assert.equal(mock.stats.shadersCreated, 0);

  // Предварительная компиляция и кэширование доверенного шейдера.
  const first = manager.precompile(FOUNDATION_SHADER_ID);
  const second = manager.precompile(FOUNDATION_SHADER_ID);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.value, second.value);
  assert.equal(manager.activeCount(), 1);
  // Промежуточные vertex/fragment шейдеры освобождены сразу после линковки.
  assert.equal(mock.stats.shadersCreated, 2);
  assert.equal(mock.stats.shadersDeleted, 2);

  manager.disposeAll();
  assert.equal(manager.activeCount(), 0);
  assert.equal(mock.stats.programsDeleted, mock.stats.programsCreated);

  // Ошибка компиляции фрагментного шейдера не оставляет висячий vertex-шейдер.
  const failCompile = createMockWebGL2({ failFragmentCompile: true });
  const m2 = createShaderManager(failCompile.gl);
  assert.equal(m2.precompile(FOUNDATION_SHADER_ID).ok, false);
  assert.equal(failCompile.stats.shadersCreated, failCompile.stats.shadersDeleted);
  assert.equal(m2.activeCount(), 0);

  // Ошибка линковки программы удаляет программу и оба шейдера.
  const failLink = createMockWebGL2({ failProgramLink: true });
  const m3 = createShaderManager(failLink.gl);
  assert.equal(m3.precompile(FOUNDATION_SHADER_ID).ok, false);
  assert.equal(failLink.stats.shadersCreated, failLink.stats.shadersDeleted);
  assert.equal(failLink.stats.programsCreated, failLink.stats.programsDeleted);
});

test('Менеджер GPU-ресурсов: переиспользование, жёсткие лимиты и нулевой остаток после disposeAll', () => {
  const mock = createMockWebGL2();
  const rm = createResourceManager(mock.gl);

  // Переиспользование буфера по ключу не создаёт дубликат GPU-буфера.
  const b1 = rm.acquireBuffer('quad', new Float32Array([0, 1]));
  const b2 = rm.acquireBuffer('quad', new Float32Array([1, 2]));
  assert.equal(b1.ok, true);
  assert.equal(b2.ok, true);
  assert.equal(b1.value, b2.value);
  assert.equal(mock.stats.buffersCreated, 1);

  // Превышение лимита размера текстуры (> maxTextureDimension) отклоняется до создания.
  assert.deepEqual(rm.acquireTexture('huge', GRAPHICS_LIMITS.maxTextureDimension + 1, 64), {
    ok: false,
    error: { code: 'capacity-exceeded' },
  });
  assert.equal(mock.stats.texturesCreated, 0);

  // Превышение лимита количества текстур (> maxTextures) отклоняется.
  for (let i = 0; i < GRAPHICS_LIMITS.maxTextures; i += 1) {
    assert.equal(rm.acquireTexture(`t${i}`, 64, 64).ok, true);
  }
  assert.deepEqual(rm.acquireTexture('overflow', 64, 64), {
    ok: false,
    error: { code: 'capacity-exceeded' },
  });

  // Полное освобождение всех ресурсов.
  rm.disposeAll();
  assert.deepEqual(rm.counts(), { buffers: 0, textures: 0, vaos: 0 });
  assert.equal(mock.stats.buffersDeleted, mock.stats.buffersCreated);
  assert.equal(mock.stats.texturesDeleted, mock.stats.texturesCreated);
});

test('Контроллер адаптивного качества: ступенчатая деградация с гистерезисом и планировщик 30 FPS', () => {
  const mock = createMockWebGL2({ maxTextureSize: 4096, maxFragmentUniformVectors: 256 });
  const caps = probeGraphicsCapabilities(mock.gl, { devicePixelRatio: 2 });
  assert.equal(caps.webgl2, true);

  const qc = createQualityController({ capabilities: caps, degradeAfterFrames: 3, recoverAfterFrames: 4 });
  assert.equal(qc.profile().tier, 'high');
  assert.equal(qc.profile().complexityTier, 2);

  // 3 тяжёлых кадра -> ступень medium.
  for (let i = 0; i < 3; i += 1) qc.recordFrameDuration(28);
  assert.equal(qc.profile().tier, 'medium');
  assert.equal(qc.profile().complexityTier, 1);

  // Ещё 3 тяжёлых кадра -> ступень low (30 FPS, масштаб 0.5).
  for (let i = 0; i < 3; i += 1) qc.recordFrameDuration(32);
  assert.equal(qc.profile().tier, 'low');
  assert.equal(qc.profile().targetFps, 30);
  assert.equal(qc.profile().resolutionScale, 0.5);

  // Планировщик кадров при 30 FPS (шаг ~33.3 мс) пропускает кадр через 16 мс и рисует через 34 мс.
  assert.equal(qc.shouldRenderFrame(1.0), true);
  assert.equal(qc.shouldRenderFrame(1.016), false);
  assert.equal(qc.shouldRenderFrame(1.034), true);

  // 4 лёгких кадра -> восстановление на ступень выше (medium).
  for (let i = 0; i < 4; i += 1) qc.recordFrameDuration(10);
  assert.equal(qc.profile().tier, 'medium');
});

test('Fallback при отсутствии WebGL2: CSS-fallback сохраняет семантику и очищает стили, а без fallback возвращается unsupported-device', async () => {
  // Без WebGL2 и без fallback -> безопасный отказ unsupported-device.
  const noBackend = createGraphicsBackend({ gl: null });
  const unsupported = await noBackend.prepare(
    { profileId: 'fluid', revision: 1, programId: FOUNDATION_SHADER_ID },
    { scope: { generation: 1, operationId: 1, clockRevision: null }, deadlineMilliseconds: 5000, cancellation: { aborted: false, onAbort: () => () => {} } },
    () => {},
  );
  assert.deepEqual(unsupported, { ok: false, error: { code: 'unsupported-device' } });

  // С CSS-fallback -> работает через общий контракт GraphicsBackend.
  const styles = new Map();
  const surface = {
    setStyle(k, v) { styles.set(k, v); },
    clear() { styles.clear(); },
  };
  const cssBackend = createGraphicsBackend({ gl: null, cssFallbackSurface: surface });
  assert.equal(cssBackend.telemetry().backendKind, 'css-fallback');

  const prep = await cssBackend.prepare(
    { profileId: 'fluid', revision: 1, programId: FOUNDATION_SHADER_ID },
    { scope: { generation: 1, operationId: 1, clockRevision: null }, deadlineMilliseconds: 5000, cancellation: { aborted: false, onAbort: () => () => {} } },
    () => {},
  );
  assert.equal(prep.ok, true);
  await prep.value.arm(
    { clock: { revision: 1, anchorFrame: 0, anchorPosition: 0, sampleRate: 48000 }, profile: { profileId: 'fluid', revision: 1, seed: 1, graphics: { profileId: 'fluid', revision: 1, programId: FOUNDATION_SHADER_ID }, audio: { profileId: 'fluid', revision: 1, programId: 'a' } }, firstAudioFrame: 0, initialParameters: createParams(0.6), gate: null },
    { scope: { generation: 1, operationId: 2, clockRevision: 1 }, deadlineMilliseconds: 5000, cancellation: { aborted: false, onAbort: () => () => {} } },
  );
  assert.deepEqual(prep.value.draw(0.5), { ok: true, value: undefined });
  assert.ok(styles.get('background').includes('radial-gradient'));

  await prep.value.dispose({ scope: { generation: 1, operationId: 3, clockRevision: 1 }, deadlineMilliseconds: 5000, cancellation: { aborted: false, onAbort: () => () => {} } });
  assert.equal(styles.size, 0);
});

test('Интеграция WebGL2 backend с PublicEngine: динамические параметры, потеря/восстановление контекста и полное освобождение ресурсов', async () => {
  const mock = createMockWebGL2();
  let frameClock = 0;
  const graphicsBackend = createGraphicsBackend({
    gl: mock.gl,
    width: 800,
    height: 600,
    devicePixelRatio: 1,
    nowMs: () => { frameClock += 4; return frameClock; },
  });

  const registry = createProfileRegistry({
    graphics: (id) => isTrustedShaderProgram(id),
    audio: (id) => id === 'test.audio.v1',
  });
  registry.register({
    id: 'fluid',
    revision: 1,
    programs: { graphics: FOUNDATION_SHADER_ID, audio: 'test.audio.v1' },
    sample: () => ({ centerX: 0, centerY: 0, spread: 0.5, depth: 0.5, activity: 0.5, pulse: 0.5 }),
  });

  const audioBackend = {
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

  const created = createPublicEngine({
    registry,
    graphics: graphicsBackend,
    audio: audioBackend,
    clock: createFakeClock(),
  });
  assert.equal(created.ok, true);
  const engine = created.value;

  assert.deepEqual(await engine.prepare(createScene(0.3)), { ok: true, value: undefined });
  assert.equal(graphicsBackend.telemetry().activeShaders, 1);
  assert.equal(graphicsBackend.telemetry().activeBuffers, 1);
  assert.equal(graphicsBackend.telemetry().activeVaos, 1);

  assert.deepEqual(await engine.start(), { ok: true, value: undefined });
  assert.deepEqual(await engine.updateParameters(createParams(0.8)), { ok: true, value: undefined });

  // Потеря контекста WebGL2 переводит движок в interrupted и очищает невалидные хэндлы.
  mock.setLost(true);
  graphicsBackend.handleContextLost();
  assert.equal(engine.snapshot().state, 'interrupted');
  assert.equal(graphicsBackend.telemetry().contextLosses, 1);
  assert.equal(graphicsBackend.telemetry().activeShaders, 0);

  // Восстановление контекста перекомпилирует шейдер и пересоздаёт VAO/VBO, затем resume возвращает running.
  mock.setLost(false);
  assert.deepEqual(graphicsBackend.handleContextRestored(), { ok: true, value: undefined });
  assert.equal(graphicsBackend.telemetry().contextRecoveries, 1);
  assert.equal(graphicsBackend.telemetry().activeShaders, 1);
  assert.deepEqual(await engine.resume(), { ok: true, value: undefined });
  assert.equal(engine.snapshot().state, 'running');

  // Полное освобождение ресурсов при dispose().
  assert.deepEqual(await engine.dispose(), { ok: true, value: undefined });
  assert.equal(graphicsBackend.telemetry().activeShaders, 0);
  assert.equal(graphicsBackend.telemetry().activeBuffers, 0);
  assert.equal(graphicsBackend.telemetry().activeVaos, 0);
});

test('3-слойный визуальный конструктор: u_layers, переключение слоёв, телеметрия и негативные кейсы', async () => {
  const {
    VISUAL_BACKGROUND_IDS,
    VISUAL_MOTIF_IDS,
    VISUAL_OPTICS_IDS,
    TRUSTED_SHADER_CATALOG,
    GRAPHICS_LIMITS,
  } = require('./.generated/graphics/src/index.js');

  assert.equal(VISUAL_BACKGROUND_IDS.length, 4);
  assert.equal(VISUAL_MOTIF_IDS.length, 5);
  assert.equal(VISUAL_OPTICS_IDS.length, 4);

  const shader = TRUSTED_SHADER_CATALOG[FOUNDATION_SHADER_ID];
  assert.ok(shader.uniforms.includes('u_layers'));
  assert.ok(shader.fragment.length <= GRAPHICS_LIMITS.maxShaderSourceBytes);

  const mock = createMockWebGL2();
  const recordedUniform4f = [];
  const origU4f = mock.gl.uniform4f;
  mock.gl.uniform4f = (loc, a, b, c, d) => {
    recordedUniform4f.push({ loc, values: [a, b, c, d] });
    origU4f(loc, a, b, c, d);
  };

  const backend = createGraphicsBackend({
    gl: mock.gl,
    width: 640,
    height: 360,
    composition: {
      background: 'mist-field',
      motif: 'optical-mist',
      optics: 'frosted-bloom',
    },
  });

  assert.deepEqual(backend.telemetry().composition, {
    background: 'mist-field',
    motif: 'optical-mist',
    optics: 'frosted-bloom',
    motifCount: 1,
  });

  const prep = await backend.prepare(
    { programId: FOUNDATION_SHADER_ID, seed: 7 },
    { scope: { generation: 1, attempt: 1 }, cancellation: { aborted: false } },
    () => {},
  );
  assert.equal(prep.ok, true);
  const prepared = prep.value;
  await prepared.arm(
    {
      scope: { generation: 1, attempt: 1 },
      firstAudioFrame: 0,
      profile: {
        id: 'fluid',
        revision: 1,
        graphics: { programId: FOUNDATION_SHADER_ID, seed: 7 },
        audio: { programId: 'test.audio.v1', seed: 7 },
      },
      initialParameters: createParams(0.5),
    },
    { scope: { generation: 1, attempt: 1 }, cancellation: { aborted: false } },
  );

  // Отрисовка передаёт индексы [1, 2, 2, 0] в uniform u_layers.
  assert.deepEqual(prepared.draw(0.5), { ok: true, value: undefined });
  const layerCall1 = recordedUniform4f.find((c) => c.values[0] === 1 && c.values[1] === 2 && c.values[2] === 2);
  assert.ok(layerCall1, 'ожидалась передача u_layers = [1, 2, 2, 0]');

  // Переключение на лету без перекомпиляции шейдера (включая motifCount = 3).
  assert.deepEqual(
    backend.setComposition({ background: 'deep-bloom', motif: 'botanical-bloom', optics: 'chromatic-veil', motifCount: 3 }),
    { ok: true, value: undefined },
  );
  assert.equal(backend.telemetry().activeShaders, 1);
  recordedUniform4f.length = 0;
  assert.deepEqual(prepared.draw(1.0), { ok: true, value: undefined });
  const layerCall2 = recordedUniform4f.find((c) => c.values[0] === 3 && c.values[1] === 1 && c.values[2] === 1 && c.values[3] === 3);
  assert.ok(layerCall2, 'ожидалась передача обновлённого u_layers = [3, 1, 1, 3]');

  // Негативные сценарии: неизвестный слой или невалидный motifCount отклоняются без мутации текущей композиции.
  assert.equal(backend.setComposition({ motif: 'powerpoint-star' }).ok, false);
  assert.equal(backend.setComposition({ background: 'unknown-bg' }).ok, false);
  assert.equal(backend.setComposition({ motifCount: 0 }).ok, false);
  assert.equal(backend.setComposition({ motifCount: 6 }).ok, false);
  assert.equal(backend.telemetry().composition.motif, 'botanical-bloom');
  assert.equal(backend.telemetry().composition.motifCount, 3);

  // Динамическое изменение размера области генерации (setViewport) и негативные кейсы.
  assert.deepEqual(backend.setViewport(390, 844), { ok: true, value: undefined });
  assert.equal(backend.telemetry().viewportWidth, 390);
  assert.equal(backend.telemetry().viewportHeight, 844);
  assert.equal(backend.setViewport(0, 500).ok, false);
  assert.equal(backend.setViewport(Number.NaN, 500).ok, false);

  await prepared.dispose();
});

test('Кастомные темы в GraphicsBackend и CSS-fallback: setTheme, u_theme* uniforms и сброс темы', async () => {
  const { TRUSTED_SHADER_CATALOG } = require('./.generated/graphics/src/index.js');
  const shader = TRUSTED_SHADER_CATALOG[FOUNDATION_SHADER_ID];
  for (const name of ['u_themeSurface', 'u_themePrimary', 'u_themeSecondary', 'u_themeHighlight', 'u_themeShadow']) {
    assert.ok(shader.uniforms.includes(name), `ожидался uniform ${name}`);
  }
  assert.ok(shader.fragment.length <= GRAPHICS_LIMITS.maxShaderSourceBytes);

  const theme = createVisualTheme({
    name: 'Emerald Velvet',
    surface: '#0B1D1A',
    primary: '#1FA67A',
    secondary: '#6BE5B8',
    highlight: '#F4FFF8',
    shadow: '#040C0B',
    grain: 0.5,
    contrast: 0.8,
  }).value;

  const mock = createMockWebGL2();
  const recordedUniform4f = [];
  const origU4f = mock.gl.uniform4f;
  mock.gl.uniform4f = (loc, a, b, c, d) => {
    recordedUniform4f.push({ loc, values: [a, b, c, d] });
    origU4f(loc, a, b, c, d);
  };

  const backend = createGraphicsBackend({ gl: mock.gl, width: 640, height: 360 });
  const prep = await backend.prepare(
    { programId: FOUNDATION_SHADER_ID, seed: 11 },
    { scope: { generation: 1, attempt: 1 }, cancellation: { aborted: false } },
    () => {},
  );
  assert.equal(prep.ok, true);
  await prep.value.arm(
    {
      scope: { generation: 1, attempt: 1 },
      firstAudioFrame: 0,
      profile: {
        id: 'fluid',
        revision: 1,
        graphics: { programId: FOUNDATION_SHADER_ID, seed: 11 },
        audio: { programId: 'test.audio.v1', seed: 11 },
      },
      initialParameters: createParams(0.5),
    },
    { scope: { generation: 1, attempt: 1 }, cancellation: { aborted: false } },
  );

  // Применяем кастомную тему без перекомпиляции шейдера.
  assert.deepEqual(backend.setTheme(theme), { ok: true, value: undefined });
  assert.deepEqual(backend.telemetry().composition.theme, theme);
  assert.equal(backend.telemetry().activeShaders, 1);

  recordedUniform4f.length = 0;
  assert.deepEqual(prep.value.draw(0.5), { ok: true, value: undefined });
  const activeSurfaceCall = recordedUniform4f.find((c) => c.values[3] === 1.0 && Math.abs(c.values[0] - theme.surface[0]) < 1e-6);
  const grainCall = recordedUniform4f.find((c) => Math.abs(c.values[3] - 0.5) < 1e-6 && Math.abs(c.values[0] - theme.primary[0]) < 1e-6);
  assert.ok(activeSurfaceCall, 'ожидалась передача u_themeSurface с флагом active=1.0');
  assert.ok(grainCall, 'ожидалась передача u_themePrimary с grain=0.5');

  // Сброс темы возвращает active=0.0 и убирает поле theme из composition.
  assert.deepEqual(backend.setTheme(null), { ok: true, value: undefined });
  assert.equal(backend.telemetry().composition.theme, undefined);

  // Невалидная тема отклоняется.
  assert.equal(backend.setTheme({ version: 1, surface: [2, 0, 0] }).ok, false);

  await prep.value.dispose();

  // CSS-fallback также применяет цвета кастомной темы.
  const styles = new Map();
  const cssBackend = createGraphicsBackend({
    gl: null,
    cssFallbackSurface: {
      setStyle(prop, val) { styles.set(prop, val); },
      clear() { styles.clear(); },
    },
    composition: { theme },
  });
  const cssPrep = await cssBackend.prepare(
    { programId: FOUNDATION_SHADER_ID, seed: 11 },
    { scope: { generation: 1, attempt: 1 }, cancellation: { aborted: false } },
    () => {},
  );
  await cssPrep.value.arm(
    {
      scope: { generation: 1, attempt: 1 },
      firstAudioFrame: 0,
      profile: {
        id: 'fluid',
        revision: 1,
        graphics: { programId: FOUNDATION_SHADER_ID, seed: 11 },
        audio: { programId: 'test.audio.v1', seed: 11 },
      },
      initialParameters: createParams(0.5),
    },
    { scope: { generation: 1, attempt: 1 }, cancellation: { aborted: false } },
  );
  assert.deepEqual(cssPrep.value.draw(0.5), { ok: true, value: undefined });
  assert.ok(String(styles.get('background')).includes('rgb(11 29 26)'), 'CSS-fallback должен использовать цвет surface из кастомной темы');
  await cssPrep.value.dispose();
});

test('Кастомные визуальные стилистики (Level 2): defineVisualStyle, createStyleCatalog, styles и setStyle', async () => {
  const {
    FOUNDATION_UNIFORMS,
    createStyleCatalog,
    defineVisualStyle,
  } = require('./.generated/graphics/src/index.js');

  const customFragment = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform float u_time;
uniform vec4 u_sem0;
uniform vec4 u_themePrimary;
void main() {
  outColor = vec4(v_uv, u_sem0.x * 0.5 + u_themePrimary.r * 0.5, 1.0);
}
`;

  const defined = defineVisualStyle({
    id: 'studio.style.liquid-horizon.v1',
    fragment: customFragment,
    extraUniforms: ['u_customPulse'],
  });
  assert.equal(defined.ok, true);
  assert.equal(defined.value.id, 'studio.style.liquid-horizon.v1');
  assert.ok(defined.value.vertex.startsWith('#version 300 es'));
  for (const name of FOUNDATION_UNIFORMS) {
    assert.ok(defined.value.uniforms.includes(name), `кастомная стилистика должна наследовать ${name}`);
  }
  assert.ok(defined.value.uniforms.includes('u_customPulse'));

  // Каталог объединяет встроенный фундамент и пользовательскую стилистику.
  const cat = createStyleCatalog([defined.value]);
  assert.equal(cat.ok, true);
  assert.equal(Object.getPrototypeOf(cat.value), null);
  assert.ok(Object.hasOwn(cat.value, FOUNDATION_SHADER_ID));
  assert.ok(Object.hasOwn(cat.value, 'studio.style.liquid-horizon.v1'));

  // Интеграция в createGraphicsBackend({ styles }) и переключение на лету через setStyle().
  const mock = createMockWebGL2();
  const backend = createGraphicsBackend({
    gl: mock.gl,
    width: 640,
    height: 360,
    styles: [defined.value],
  });
  const prep = await backend.prepare(
    { programId: FOUNDATION_SHADER_ID, seed: 7 },
    { scope: { generation: 1, attempt: 1 }, cancellation: { aborted: false } },
    () => {},
  );
  assert.equal(prep.ok, true);
  await prep.value.arm(
    {
      scope: { generation: 1, attempt: 1 },
      firstAudioFrame: 0,
      profile: {
        id: 'fluid',
        revision: 1,
        graphics: { programId: FOUNDATION_SHADER_ID, seed: 7 },
        audio: { programId: 'test.audio.v1', seed: 7 },
      },
      initialParameters: createParams(0.5),
    },
    { scope: { generation: 1, attempt: 1 }, cancellation: { aborted: false } },
  );

  assert.deepEqual(backend.setStyle('studio.style.liquid-horizon.v1'), { ok: true, value: undefined });
  assert.equal(backend.telemetry().activeShaders, 2);
  assert.deepEqual(prep.value.draw(0.5), { ok: true, value: undefined });

  // Неизвестная стилистика отклоняется, текущая остаётся активной.
  assert.equal(backend.setStyle('untrusted.evil.v1').ok, false);
  await prep.value.dispose();

  // Негативные кейсы валидации defineVisualStyle / createStyleCatalog.
  assert.equal(defineVisualStyle({ id: FOUNDATION_SHADER_ID, fragment: customFragment }).ok, false);
  assert.equal(defineVisualStyle({ id: '__proto__', fragment: customFragment }).ok, false);
  assert.equal(defineVisualStyle({ id: 'studio.bad.v1', fragment: 'void main(){}' }).ok, false);
  assert.equal(defineVisualStyle({ id: 'studio.big.v1', fragment: `#version 300 es\n${'a'.repeat(GRAPHICS_LIMITS.maxShaderSourceBytes)}` }).ok, false);
  assert.equal(defineVisualStyle({ id: 'studio.badu.v1', fragment: customFragment, extraUniforms: ['1invalid'] }).ok, false);
  assert.equal(createStyleCatalog([defined.value, defined.value]).ok, false);
});

test('Система слоёв и эффектов в GraphicsBackend: setLayers, setEffects и передача u_effects/u_layer* uniforms', async () => {
  const { createLayerStack, createVisualEffects } = require('./.generated/sdk/src/index.js');
  const { TRUSTED_SHADER_CATALOG } = require('./.generated/graphics/src/index.js');
  const shader = TRUSTED_SHADER_CATALOG[FOUNDATION_SHADER_ID];
  assert.ok(shader.fragment.length <= GRAPHICS_LIMITS.maxShaderSourceBytes, `размер шейдера ${shader.fragment.length} не должен превышать лимит`);
  for (const name of ['u_effects0', 'u_effects1', 'u_layerPos[0]', 'u_layerColA[0]', 'u_layerColB[7]']) {
    assert.ok(shader.uniforms.includes(name), `ожидался uniform ${name}`);
  }

  const effects = createVisualEffects({ grain: 0.6, bloom: 0.5, soften: 0.65, glass: 0.35, starlight: 0.45, vignette: 0.2 }).value;
  const layers = createLayerStack([
    { kind: 'gradient', colorA: '#1E4DB7', colorB: '#89BDF6' },
    { kind: 'shape', shape: 'petal', symmetry: 5, blur: 0.7, glow: 0.65, colorA: '#FF6B2B', colorB: '#FFF0E6' },
  ]).value;

  const mock = createMockWebGL2();
  const recorded = [];
  const origU4f = mock.gl.uniform4f;
  mock.gl.uniform4f = (loc, a, b, c, d) => {
    recorded.push({ loc, values: [a, b, c, d] });
    origU4f(loc, a, b, c, d);
  };

  const backend = createGraphicsBackend({ gl: mock.gl, width: 640, height: 360 });
  const prep = await backend.prepare(
    { programId: FOUNDATION_SHADER_ID, seed: 42 },
    { scope: { generation: 1, attempt: 1 }, cancellation: { aborted: false } },
    () => {},
  );
  assert.equal(prep.ok, true);
  await prep.value.arm(
    {
      scope: { generation: 1, attempt: 1 },
      firstAudioFrame: 0,
      profile: {
        id: 'fluid',
        revision: 1,
        graphics: { programId: FOUNDATION_SHADER_ID, seed: 42 },
        audio: { programId: 'test.audio.v1', seed: 42 },
      },
      initialParameters: createParams(0.5),
    },
    { scope: { generation: 1, attempt: 1 }, cancellation: { aborted: false } },
  );

  assert.deepEqual(backend.setEffects(effects), { ok: true, value: undefined });
  assert.deepEqual(backend.setLayers(layers), { ok: true, value: undefined });
  assert.deepEqual(backend.telemetry().composition.effects, effects);
  assert.deepEqual(backend.telemetry().composition.layers, layers);

  recorded.length = 0;
  assert.deepEqual(prep.value.draw(0.5), { ok: true, value: undefined });
  assert.ok(recorded.some((r) => Math.abs(r.values[0] - 0.6) < 1e-6 && Math.abs(r.values[3] - 0.35) < 1e-6), 'ожидался u_effects0');
  assert.ok(recorded.some((r) => Math.abs(r.values[0] - 0.45) < 1e-6 && r.values[2] === 1 && r.values[3] === 2), 'ожидался u_effects1 с layerCount=2');

  // Сброс эффектов и слоёв
  assert.deepEqual(backend.setEffects(null), { ok: true, value: undefined });
  assert.deepEqual(backend.setLayers(null), { ok: true, value: undefined });
  assert.equal(backend.telemetry().composition.effects, undefined);
  assert.equal(backend.telemetry().composition.layers, undefined);

  // Негативные сценарии
  assert.equal(backend.setEffects({ version: 1, grain: 2 }).ok, false);
  assert.equal(backend.setLayers({ version: 1, layers: [] }).ok, false);
  await prep.value.dispose();
});
