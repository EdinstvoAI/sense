const vertex = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const fragment = `#version 300 es
precision highp float;
precision highp int;
uniform vec2 uSize;
uniform vec2 uCenter;
uniform float uTime;
uniform float uSpread;
uniform float uDepth;
uniform float uPulse;
uniform float uActivity;
uniform float uContrast;
uniform float uBlur;
uniform float uRefraction;
uniform float uLayers;
uniform float uSoftness;
uniform float uWarp;
uniform float uDensity;
uniform float uMotionSpeed;
uniform float uPulseAmp;
uniform float uTemp;
uniform float uLuminance;
uniform float uAccent;
uniform float uGrain;
uniform uint uSeed;
uniform int uMode;
out vec4 color;

float hash(vec2 p) {
  uvec2 cell = uvec2(ivec2(p) + 4096);
  uint n = (cell.x * 1597334677u) ^ (cell.y * 3812015801u) ^ uSeed;
  n ^= n >> 16u;
  n *= 0x7feb352du;
  return float(n & 0x00ffffffu) / 16777215.0;
}

vec2 hash2(vec2 p) {
  return vec2(hash(p), hash(p + vec2(37.0, 17.0)));
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float value = 0.0;
  float amp = 0.55;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; ++i) {
    value += amp * noise2(p);
    p = rot * p * 2.02 + vec2(9.3, 5.7);
    amp *= 0.48;
  }
  return value;
}

// Чистое акварельное наложение поверх белого: сохраняет яркость и чистоту цвета без серой грязи.
vec3 glaze(vec3 baseCol, vec3 tint, float alpha) {
  float a = clamp(alpha, 0.0, 1.0);
  vec3 mult = baseCol * mix(vec3(1.0), tint, 0.65);
  return mix(baseCol, mix(tint, mult, 0.35), a);
}

// Метод 0: Шум и деформация — глубокий цикл дыхания (плавное нарастание, уплотнение и мягкое отпускание).
vec3 renderBreathingSilk(vec2 p, vec2 uv, float t, vec3 bg, vec3 colA, vec3 colB, vec3 colC) {
  vec3 col = bg;
  // Медленная волна вдоха (нарастание и уплотнение) и выдоха (отпускание).
  float swell = 0.25 + 0.75 * (0.5 + 0.5 * sin(t * 0.62 + 0.35));
  float swellSmooth = swell * swell * (3.0 - 2.0 * swell);
  float densityWave = mix(0.48, 1.15, swellSmooth) * (0.85 + 0.35 * uActivity);
  float pulseLift = 1.0 + uPulseAmp * (uPulse - 0.5) * 0.28;

  for (int i = 0; i < 6; ++i) {
    float fi = float(i) / 5.0;
    float scale = mix(1.15, 0.55, swellSmooth) * (0.80 + 0.42 * fi);
    vec2 q = p * scale;
    float ang = t * (0.15 + 0.06 * fi) + fi * 1.4;
    vec2 warp = vec2(
      fbm(q * (1.2 + 0.6 * uDensity) + vec2(cos(ang), sin(ang)) * 0.8 + fi * 2.1),
      fbm(q * (1.2 + 0.6 * uDensity) - vec2(sin(ang), cos(ang)) * 0.8 + fi * 4.3)
    ) - 0.5;
    float field = fbm((q + warp * (0.95 + 1.45 * uWarp) * densityWave) * (1.25 + 0.35 * fi) + vec2(0.0, t * 0.14));
    float threshold = mix(0.56, 0.20, swellSmooth);
    float band = smoothstep(threshold - 0.16 - 0.12 * uSoftness, threshold + 0.24 + 0.10 * uBlur, field);
    float radial = exp(-dot(p * (0.52 - 0.18 * swellSmooth), p * (0.52 - 0.18 * swellSmooth)));
    float alpha = band * radial * (0.28 + 0.42 * swellSmooth) * (0.82 + 0.35 * uContrast) * pulseLift;
    vec3 layerTint = mix(colA, mix(colB, colC, fi), clamp(fi * 0.85 + swellSmooth * 0.25, 0.0, 1.0));
    col = glaze(col, layerTint, alpha);
  }
  // Мягкое жемчужное свечение в центре при пике вдоха.
  float halo = exp(-dot(p * 1.15, p * 1.15)) * swellSmooth * (0.16 + 0.18 * uDepth);
  col = mix(col, mix(vec3(1.0), colC, 0.25), halo);
  return col;
}

// Метод 1: Поле расстояний — 3D-параллакс с отъездом камеры (dolly-out) среди мягких цветных блобов (по новому референсу).
vec3 renderParallaxBlobs(vec2 p, vec2 uv, float t, vec3 bg, vec3 colA, vec3 colB, vec3 colC) {
  // Светлый воздушный коридор с лёгким свечением в глубине.
  vec3 col = mix(bg, mix(bg, colA, 0.08), clamp(length(p * 0.6), 0.0, 1.0));
  float speed = 0.22 + 0.24 * uMotionSpeed;
  float breath = 1.0 + uPulseAmp * (uPulse - 0.5) * 0.22;

  // 8 слоёв глубины, непрерывно уходящих вдаль (мы отъезжаем назад).
  for (int i = 7; i >= 0; --i) {
    float fi = float(i);
    // z циклически растёт от ближнего плана (0.35) к дальнему (4.35) — эффект отъезда!
    float cycle = fract(fi / 8.0 + t * speed * 0.28);
    float z = 0.38 + cycle * 3.85;
    float fadeIn = smoothstep(0.0, 0.14, cycle);
    float fadeOut = 1.0 - smoothstep(0.76, 1.0, cycle);
    float layerVis = fadeIn * fadeOut;

    float layerId = floor(fi / 8.0 + t * speed * 0.28) * 8.0 + fi;
    vec2 rnd = hash2(vec2(layerId, 13.0));
    // Блобы располагаются по бокам и вокруг центрального светлого коридора (как на референсе).
    float side = (mod(fi, 2.0) < 0.5 ? -1.0 : 1.0);
    vec2 anchor = vec2(
      side * (0.58 + 0.55 * rnd.x),
      (rnd.y - 0.5) * 1.15
    );
    vec2 proj = (p - anchor / z) * z;
    // Органическая мягкая форма блоба (деформированный SDF).
    float ang = atan(proj.y, proj.x);
    float wobble = 0.12 * sin(ang * 2.0 + t * 0.6 + fi) + 0.07 * cos(ang * 3.0 - t * 0.4 + fi * 2.0);
    float radius = (0.48 + 0.34 * uSpread) * breath * (0.85 + 0.3 * hash(vec2(layerId, 29.0)));
    float dist = length(proj * vec2(0.88, 1.06)) - (radius + wobble * (0.5 + 0.7 * uWarp));

    // Оптическая мягкость: ближние и самые дальние чуть мягче, средний план в фокусе.
    float dof = 0.035 + 0.14 * abs(cycle - 0.42) + 0.06 * uBlur + 0.04 * uSoftness;
    float body = 1.0 - smoothstep(-dof, dof, dist);

    // Объёмный градиент внутри блоба (светлый край, сочная середина).
    float shade = clamp(0.55 - 0.38 * proj.x - 0.32 * proj.y, 0.0, 1.0);
    vec3 blobBase = mod(fi, 3.0) < 1.0 ? colA : (mod(fi, 3.0) < 2.0 ? colB : colC);
    vec3 blobLight = mix(blobBase, vec3(1.0, 0.99, 1.0), 0.38 * shade);
    vec3 blobDeep = mix(blobBase, colC * 0.85, 0.25 * (1.0 - shade));
    vec3 blobCol = mix(blobDeep, blobLight, shade);

    // Нежная акварельная россыпь по краю (как зелёные брызги на референсе).
    float edgeBand = exp(-abs(dist) * 14.0) * (0.3 + 0.5 * uDensity);
    float mistDots = step(0.76, noise2(proj * 18.0 + fi * 5.0)) * edgeBand;
    blobCol = mix(blobCol, colB, mistDots * 0.45);

    float alpha = body * layerVis * (0.58 + 0.28 * uContrast) * (0.72 + 0.28 * uDepth);
    col = glaze(col, blobCol, alpha);
  }
  return col;
}

// Вспомогательная функция: один симметричный цветок из N полноценных лепестков.
float flowerShape(vec2 p, float petals, float radius, float rot, float softness) {
  float r = length(p);
  float a = atan(p.y, p.x) + rot;
  float lobe = pow(0.5 + 0.5 * cos(a * petals), 1.35);
  float edge = radius * (0.36 + 0.64 * lobe);
  float body = 1.0 - smoothstep(edge - 0.04 - 0.05 * softness, edge + 0.03 + 0.05 * softness, r);
  float vein = exp(-abs(sin(a * petals * 0.5)) * 22.0) * smoothstep(edge, 0.02, r);
  return clamp(body * (0.78 + 0.22 * vein), 0.0, 1.0);
}

// Метод 2: Процедурное ветвление — распускающаяся цветочная мандала/мантра с цветами внутри лепестков.
vec3 renderMantraLotus(vec2 p, vec2 uv, float t, vec3 bg, vec3 colA, vec3 colB, vec3 colC) {
  vec3 col = mix(bg, mix(bg, colA, 0.08), smoothstep(0.0, 1.3, length(p)));
  float bloom = 0.88 + 0.24 * sin(t * 0.55) * (0.5 + 0.5 * uPulseAmp);
  float nPetals = 6.0 + floor(uDensity * 2.5) * 2.0;
  float rScale = (0.65 + 0.85 * uSpread) * bloom;

  // Внешний ярус крупных полупрозрачных лепестков (на весь кадр).
  float outer = flowerShape(p, nPetals, 1.15 * rScale, t * 0.14, uSoftness * 0.6 + 0.15 * uBlur);
  col = glaze(col, mix(colA, colB, 0.30), outer * (0.58 + 0.22 * uContrast));

  // Средний ярус лепестков, вращающийся в противофазе.
  float mid = flowerShape(p, nPetals, 0.82 * rScale, -t * 0.20 + 3.14159 / nPetals, uSoftness * 0.45);
  col = glaze(col, mix(colB, colC, 0.35), mid * (0.66 + 0.22 * uAccent));

  // Рекурсивное ветвление: малые цветки, распускающиеся ВНУТРИ каждого основного лепестка!
  float angle = atan(p.y, p.x) + t * 0.14;
  float sector = 6.2831853 / nPetals;
  float localA = mod(angle + 0.5 * sector, sector) - 0.5 * sector;
  float r = length(p);
  vec2 inPetal = vec2(r * cos(localA), r * sin(localA));

  vec2 subCenter1 = vec2(0.56 * rScale, 0.0);
  float subFlower1 = flowerShape(inPetal - subCenter1, 6.0, 0.30 * rScale, -t * 0.45, uSoftness * 0.35);
  col = glaze(col, mix(colA, colC, 0.55), subFlower1 * (0.74 + 0.22 * uAccent));

  // Второй уровень ветвления — крошечные цветки ближе к краям лепестков.
  vec2 subCenter2 = vec2(0.86 * rScale, 0.0);
  float subFlower2 = flowerShape(inPetal - subCenter2, 5.0, 0.16 * rScale, t * 0.65, uSoftness * 0.3);
  col = glaze(col, colC, subFlower2 * (0.78 + 0.20 * uContrast));

  // Внутренняя сияющая розетка-сердцевина.
  float core = flowerShape(p, nPetals * 2.0, 0.36 * rScale, t * 0.30, uSoftness * 0.3);
  col = glaze(col, mix(colC, colA, 0.45), core * 0.72);
  float centerGlow = exp(-r * r * (10.0 - 3.0 * uDepth)) * (0.55 + 0.25 * uPulse);
  col = mix(col, vec3(1.0, 0.99, 0.98), clamp(centerGlow, 0.0, 0.85));

  // Тонкие световые ореолы на контурах (оптическая глубина).
  float ring = exp(-abs(r - 0.56 * rScale) * 28.0) * (0.20 + 0.24 * uRefraction);
  col = mix(col, mix(vec3(1.0), colB, 0.4), ring);
  return col;
}

// Метод 3: Оптическое затенение — кристально чистые световые вуали со спектральной кромкой на белом фоне.
vec3 renderCleanOpticalVeils(vec2 p, vec2 uv, float t, vec3 bg, vec3 colA, vec3 colB, vec3 colC) {
  // Кристально чистый светлый фон (или мягкий перламутр), без серой грязи.
  vec3 col = mix(vec3(0.99, 0.99, 0.995), bg, 0.35);
  float breath = 1.0 + uPulseAmp * (uPulse - 0.5) * 0.26;

  for (int i = 0; i < 5; ++i) {
    float fi = float(i) / 4.0;
    float xOff = (fi - 0.5) * 0.54 * uSpread;
    float curve = 0.16 * sin(p.y * (2.1 + fi * 0.7) + t * (0.38 + 0.09 * fi) + fi * 1.9) * (0.55 + 0.65 * uWarp);
    float width = (0.30 - 0.03 * fi) * uSpread * breath;
    float taper = smoothstep(0.86, -0.60, p.y);
    float dist = abs(p.x - xOff - curve) - width * (0.32 + 0.68 * taper);
    float blur = 0.022 + 0.095 * (abs(fi - 0.48) + uBlur * 0.35);
    float vertMask = smoothstep(-0.92, -0.35, p.y) * (1.0 - smoothstep(0.45, 0.90, p.y));
    float veil = (1.0 - smoothstep(-blur, blur, dist)) * vertMask;

    // Чистая призматическая спектральная кромка на белом (радужный акварельный край).
    float shift = 0.008 + 0.015 * uRefraction;
    float rimR = exp(-abs(dist - shift) / (0.016 + 0.014 * uSoftness)) * vertMask;
    float rimG = exp(-abs(dist) / (0.018 + 0.014 * uSoftness)) * vertMask;
    float rimB = exp(-abs(dist + shift) / (0.016 + 0.014 * uSoftness)) * vertMask;

    vec3 veilTint = mix(colA, mix(colB, colC, fi), 0.35 + 0.55 * fi);
    col = glaze(col, veilTint, veil * (0.32 + 0.22 * uContrast) * (0.78 + 0.22 * uLayers));

    // Чистые спектральные рефлексы по кромкам без потемнения фона.
    col = glaze(col, vec3(0.98, 0.48, 0.66), rimR * (0.28 + 0.32 * uAccent));
    col = glaze(col, vec3(0.32, 0.84, 0.88), rimB * (0.28 + 0.32 * uAccent));
    col = mix(col, vec3(1.0), rimG * 0.18);
  }
  return col;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec2 p = (gl_FragCoord.xy - 0.5 * uSize) / uSize.y * 2.0 - uCenter;
  float t = uTime * (0.26 + 0.42 * uMotionSpeed);

  // Чистый белый / жемчужный светлый фон везде (управляется uLuminance и uTemp).
  vec3 pureWhite = mix(vec3(0.975, 0.985, 0.995), vec3(0.995, 0.982, 0.986), uTemp);
  vec3 softMist = mix(vec3(0.91, 0.94, 0.98), vec3(0.96, 0.93, 0.95), uTemp);
  vec3 bg = mix(softMist, pureWhite, smoothstep(0.05, 0.65, uLuminance));

  // Чистые свежие пастельные тона (как на референсе: пудрово-розовый, весенняя мята/бирюза, небесный кобальт).
  vec3 colA = mix(vec3(0.42, 0.72, 0.96), vec3(0.98, 0.66, 0.79), 0.25 + 0.75 * uTemp);
  vec3 colB = mix(vec3(0.36, 0.86, 0.78), vec3(0.68, 0.91, 0.64), 0.20 + 0.75 * uTemp);
  vec3 colC = mix(vec3(0.24, 0.48, 0.88), vec3(0.92, 0.48, 0.68), 0.20 + 0.70 * uTemp);

  vec3 outCol;
  if (uMode == 0) {
    outCol = renderBreathingSilk(p, uv, t, bg, colA, colB, colC);
  } else if (uMode == 1) {
    outCol = renderParallaxBlobs(p, uv, t, bg, colA, colB, colC);
  } else if (uMode == 2) {
    outCol = renderMantraLotus(p, uv, t, bg, colA, colB, colC);
  } else {
    outCol = renderCleanOpticalVeils(p, uv, t, bg, colA, colB, colC);
  }

  // Ультра-тонкий дизеринг против бандинга (в 4 раза мягче, без грязи).
  float dither = (hash(gl_FragCoord.xy + fract(uTime) * 60.0) - 0.5) * uGrain * 0.22 * (0.7 + 0.3 * uActivity);
  color = vec4(clamp(outCol + dither, 0.0, 1.0), 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Ошибка компиляции шейдера: ${log}`);
  }
  return shader;
}

export function createField(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: false });
  if (!gl) throw new Error('В этом браузере недоступен WebGL 2.');
  const program = gl.createProgram();
  const shaders = [];
  try {
    shaders.push(compile(gl, gl.VERTEX_SHADER, vertex));
    shaders.push(compile(gl, gl.FRAGMENT_SHADER, fragment));
    for (const shader of shaders) gl.attachShader(program, shader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Не удалось связать шейдеры: ${gl.getProgramInfoLog(program)}`);
    }
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    for (const shader of shaders) gl.deleteShader(shader);
  }
  gl.useProgram(program);
  const names = [
    'Size', 'Center', 'Time', 'Spread', 'Depth', 'Pulse', 'Activity',
    'Contrast', 'Blur', 'Refraction', 'Layers', 'Softness', 'Warp',
    'Density', 'MotionSpeed', 'PulseAmp',
    'Temp', 'Luminance', 'Accent', 'Grain', 'Seed', 'Mode',
  ];
  const uniform = Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, `u${name}`)]));
  const activeUniforms = [];
  const uniformCount = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let index = 0; index < uniformCount; index += 1) {
    const info = gl.getActiveUniform(program, index);
    if (info) activeUniforms.push(info.name);
  }
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const loss = gl.getExtension('WEBGL_lose_context');
  let query = null;

  return {
    features: { gpuTimer: Boolean(timer), contextLoss: Boolean(loss) },
    activeUniforms,
    isContextLost: () => gl.isContextLost(),
    loseContext() {
      if (!loss) return false;
      loss.loseContext();
      return true;
    },
    renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    readUniforms() {
      const values = {};
      for (const name of names) {
        const location = uniform[name];
        if (!location) continue;
        const value = gl.getUniform(program, location);
        values[`u${name}`] = ArrayBuffer.isView(value) ? Array.from(value) : value;
      }
      return values;
    },
    draw(time, frame, seed, mode, targets = null) {
      let gpuMs = null;
      if (query && gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
        if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) gpuMs = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
        gl.deleteQuery(query);
        query = null;
      }
      const measure = timer && !query;
      if (measure) {
        query = gl.createQuery();
        gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uniform.Size, canvas.width, canvas.height);
      gl.uniform2f(uniform.Center, frame.centerX, frame.centerY);
      gl.uniform1f(uniform.Time, time);
      gl.uniform1f(uniform.Spread, frame.spread);
      gl.uniform1f(uniform.Depth, frame.depth);
      gl.uniform1f(uniform.Pulse, frame.pulse);
      gl.uniform1f(uniform.Activity, frame.activity);
      gl.uniform1f(uniform.Contrast, targets?.fieldContrast ?? 0.48);
      gl.uniform1f(uniform.Blur, targets?.blurDepth ?? 0.54);
      gl.uniform1f(uniform.Refraction, targets?.refraction ?? 0.45);
      gl.uniform1f(uniform.Layers, targets?.layerSeparation ?? 0.58);
      gl.uniform1f(uniform.Softness, targets?.formSoftness ?? 0.68);
      gl.uniform1f(uniform.Warp, targets?.warpAmount ?? 0.52);
      gl.uniform1f(uniform.Density, targets?.elementDensity ?? 0.5);
      gl.uniform1f(uniform.MotionSpeed, targets?.motionSpeed ?? 0.38);
      gl.uniform1f(uniform.PulseAmp, targets?.pulseAmplitude ?? 0.25);
      gl.uniform1f(uniform.Temp, targets?.paletteTemperature ?? 0.55);
      gl.uniform1f(uniform.Luminance, targets?.paletteLuminance ?? 0.62);
      gl.uniform1f(uniform.Accent, targets?.accentSaturation ?? 0.48);
      gl.uniform1f(uniform.Grain, targets?.grainAmount ?? 0.025);
      gl.uniform1ui(uniform.Seed, seed);
      gl.uniform1i(uniform.Mode, mode);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (measure) gl.endQuery(timer.TIME_ELAPSED_EXT);
      return gpuMs;
    },
    dispose() {
      if (query) gl.deleteQuery(query);
      gl.deleteProgram(program);
      if (!gl.isContextLost()) {
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    },
  };
}
