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

// Деликатная россыпь мелких органических частиц-пыльцы (по 3-му референсу).
float stippleDots(vec2 p, float scale) {
  vec2 g = p * scale;
  vec2 id = floor(g);
  vec2 f = fract(g);
  vec2 rnd = hash2(id);
  float d = length(f - (0.2 + 0.6 * rnd));
  float present = step(0.58, hash(id + 113.0));
  return present * (1.0 - smoothstep(0.06, 0.16, d));
}

// Метод 0: Глубокие туманные шёлковые волны с оптическим фокусом и бирюзово-индиговым свечением.
vec3 renderFluidSilk(vec2 p, vec2 uv, float t, vec3 bg, vec3 primary, vec3 deepTone, vec3 warmAccent) {
  vec3 col = bg;
  float breath = 1.0 + uPulseAmp * (uPulse - 0.5) * 0.35;
  int count = 5;
  for (int i = 0; i < 5; ++i) {
    float fi = float(i) / float(count - 1);
    float z = 0.35 + 0.65 * fi;
    float yBase = mix(-0.62, 0.52, fi) + 0.08 * sin(t * 0.35 + fi * 2.7);
    float freq = 1.35 + 0.85 * uDensity + fi * 0.55;
    float wave = 0.22 * uSpread * sin(p.x * freq + t * (0.28 + 0.18 * fi) + fi * 2.1);
    wave += 0.16 * uWarp * (fbm(vec2(p.x * (1.4 + fi * 0.4) + t * 0.12, fi * 3.1 - t * 0.09)) - 0.5);
    float dy = p.y - (yBase + wave);
    // Оптическая глубина резкости: центральные слои чётче, дальние мягче растворены в тумане.
    float focusDist = abs(fi - 0.52);
    float edgeBlur = mix(0.035, 0.24, clamp(focusDist * (1.2 + uBlur) + uSoftness * 0.22, 0.0, 1.0));
    float crest = smoothstep(edgeBlur, -edgeBlur * 0.35, dy);
    float bodyFade = exp(-max(0.0, -dy) * (2.6 - 0.9 * uDepth));
    float rimGlow = exp(-abs(dy) / (0.04 + 0.08 * edgeBlur)) * (0.35 + 0.35 * uContrast);
    float layerAlpha = crest * bodyFade * (0.28 + 0.38 * z) * breath;
    vec3 layerCol = mix(primary, deepTone, clamp(fi * 0.72 + (1.0 - bodyFade) * 0.4, 0.0, 1.0));
    layerCol = mix(layerCol, warmAccent, rimGlow * 0.35);
    col = mix(col, layerCol, clamp(layerAlpha, 0.0, 0.88));
  }
  // Верхнее и нижнее молочное свечение тумана (как на референсе с гайванью).
  float mist = smoothstep(0.18, 0.96, abs(uv.y - 0.52) * 1.45) * (0.38 + 0.34 * uBlur);
  col = mix(col, bg * 1.04, clamp(mist, 0.0, 0.78));
  return col;
}

// Метод 1: Матовый полупрозрачный архитектурный объём со слоистыми волнистыми пластинами внутри (Референс 2).
vec3 renderFrostedStack(vec2 p, vec2 uv, float t, vec3 bg, vec3 primary, vec3 deepTone, vec3 warmAccent) {
  vec3 col = mix(bg * 1.03, bg * 0.95, uv.y);
  // Геометрия полупрозрачного стеклянного блока (левая и правая грани с мягкой перспективой).
  float splitX = -0.18 + 0.06 * sin(t * 0.25);
  float roofY = 0.56 - abs(p.x - splitX) * 0.14;
  float leftWall = -0.96;
  float rightWall = 0.98;
  float inX = smoothstep(leftWall - 0.03, leftWall + 0.03, p.x) * (1.0 - smoothstep(rightWall - 0.03, rightWall + 0.03, p.x));
  float inY = smoothstep(-0.78, -0.42, p.y) * (1.0 - smoothstep(roofY - 0.018, roofY + 0.018, p.y));
  float glassMask = inX * inY;

  // Внутренние полупрозрачные волнистые пластины (8 слоёв).
  float sideFactor = smoothstep(splitX - 0.02, splitX + 0.02, p.x);
  vec2 innerP = vec2((p.x - splitX) * mix(1.55, 1.0, sideFactor), p.y);
  float stackMask = smoothstep(-0.82, -0.68, p.x) * (1.0 - smoothstep(0.68, 0.82, p.x));
  stackMask *= smoothstep(-0.72, -0.45, p.y) * (1.0 - smoothstep(0.36, 0.48, p.y));

  float plates = 0.0;
  float edges = 0.0;
  int layers = 8;
  for (int i = 0; i < 8; ++i) {
    float fi = float(i) / float(layers - 1);
    float ySlot = mix(-0.56, 0.28, fi);
    float phase = t * 0.45 + fi * 0.65;
    float arch = 0.075 * sin(innerP.x * (2.6 + 1.4 * uDensity) + phase)
               - 0.06 * cos(innerP.x * 1.6 - phase * 0.7) * (0.6 + 0.6 * uWarp);
    float dy = innerP.y - (ySlot + arch);
    // Чёткая верхняя грань каждой пластины + мягкое растворение вниз.
    float sharp = 0.008 + 0.014 * uSoftness;
    float plateBody = smoothstep(sharp, -sharp * 0.5, dy) * exp(-max(0.0, -dy) * (9.5 + 3.0 * uLayers));
    float plateEdge = exp(-abs(dy) / (0.007 + 0.008 * uBlur));
    plates += plateBody * (0.28 + 0.22 * (1.0 - fi));
    edges += plateEdge * (0.30 + 0.25 * uContrast);
  }

  vec3 glassBase = mix(bg * 0.89, mix(bg, primary, 0.22), 0.55 + 0.25 * (1.0 - sideFactor));
  vec3 plateTint = mix(primary, deepTone, 0.35 + 0.35 * (1.0 - sideFactor));
  vec3 blockCol = mix(glassBase, plateTint, clamp(plates * stackMask * 0.85, 0.0, 0.85));
  blockCol = mix(blockCol, mix(deepTone, warmAccent, 0.25), clamp(edges * stackMask * 0.52, 0.0, 0.72));

  // Вертикальная грань преломления куба и мягкий свет по верхней кромке.
  float ridge = exp(-abs(p.x - splitX) * 28.0) * (0.18 + 0.22 * uRefraction);
  float topSheen = exp(-abs(p.y - roofY) * 22.0) * 0.16;
  blockCol += vec3(0.95, 0.97, 0.99) * (ridge + topSheen);

  // Рассеянный нижний туман, скрывающий основание куба (как на Референсе 2).
  float floorMist = smoothstep(-0.22, -0.78, p.y) * (0.68 + 0.25 * uBlur);
  col = mix(col, blockCol, glassMask * (0.86 + 0.10 * uActivity));
  col = mix(col, bg * 1.02, clamp(floorMist, 0.0, 0.92));
  return col;
}

// Метод 2: Органический силуэт + пудровое облако лепестков + деликатные частицы-пыльца (Референс 3 + branch).
vec3 renderBotanicalCloud(vec2 p, vec2 uv, float t, vec3 bg, vec3 primary, vec3 deepTone, vec3 warmAccent) {
  vec3 paperBg = mix(vec3(0.95, 0.94, 0.96), vec3(0.98, 0.93, 0.94), 0.45 + 0.45 * uTemp);
  vec3 col = mix(bg, paperBg, smoothstep(0.18, 0.78, uLuminance) * 0.85);
  col = mix(col, mix(col, vec3(0.98, 0.86, 0.91), 0.35), smoothstep(0.0, 1.0, uv.y) * 0.65);

  float sway = 0.08 * sin(t * 0.42) * (0.5 + 0.7 * uWarp);
  // Плавная изогнутая кривая стебля (без жёсткой вилки — как на 3-м референсе).
  float stemY = clamp((p.y + 0.95) / 0.98, 0.0, 1.0);
  float curveX = -0.06 + 0.24 * sin(stemY * 2.15 - 0.35) + sway * stemY * stemY;
  float inStemY = smoothstep(-0.98, -0.88, p.y) * (1.0 - smoothstep(-0.02, 0.14, p.y));
  float stemDist = abs(p.x - curveX);
  float taper = mix(0.013, 0.006, stemY) + 0.004 * uSoftness;
  float stemMask = (1.0 - smoothstep(taper, taper + 0.012 + 0.010 * uBlur, stemDist)) * inStemY;

  // Воздушный многослойный бутон-облако, раскрывающийся из вершины стебля.
  float breath = 1.0 + uPulseAmp * (uPulse - 0.5) * 0.28;
  vec2 tip = vec2(-0.06 + 0.24 * sin(1.8) + sway, 0.04);
  vec2 c1 = tip + vec2(-0.18, 0.28);
  vec2 c2 = tip + vec2(0.14, 0.34);
  vec2 c3 = tip + vec2(-0.02, 0.46);
  float nCloud = (fbm(p * (2.4 + uDensity) + vec2(t * 0.10, -t * 0.07)) - 0.5) * 0.20 * (0.5 + uWarp);
  float lobe1 = 1.0 - smoothstep(0.05, 0.56 * uSpread * breath + 0.18 * uBlur, length((p - c1) * vec2(0.82, 1.0)) + nCloud);
  float lobe2 = 1.0 - smoothstep(0.05, 0.52 * uSpread * breath + 0.18 * uBlur, length((p - c2) * vec2(0.88, 0.95)) - nCloud * 0.75);
  float lobe3 = 1.0 - smoothstep(0.04, 0.48 * uSpread * breath + 0.16 * uBlur, length((p - c3) * vec2(0.95, 0.85)) + nCloud * 0.5);
  float cloud = clamp(lobe1 * 0.72 + lobe2 * 0.68 + lobe3 * 0.62, 0.0, 1.0);

  // Нежная пудрово-розовая / акварельная палитра бутона.
  vec3 blush = mix(vec3(0.74, 0.84, 0.95), vec3(0.98, 0.64, 0.79), 0.35 + 0.65 * uTemp);
  vec3 blushCore = mix(primary, vec3(0.94, 0.44, 0.66), 0.35 + 0.65 * uTemp);
  col = mix(col, blush, cloud * (0.55 + 0.25 * uContrast));
  col = mix(col, blushCore, pow(cloud, 2.0) * (0.36 + 0.28 * uAccent));

  // Стебель сизо-голубого оттенка, мягко вплавляющийся в основание бутона.
  vec3 stemCol = mix(deepTone, vec3(0.36, 0.52, 0.62), 0.55);
  col = mix(col, stemCol, stemMask * 0.82);

  // Контрастная деликатная пыльца/крапинки (по 3-му референсу).
  float dots = stippleDots(p + vec2(0.0, -t * 0.012), 28.0 + 16.0 * uDensity);
  float dotMask = clamp(cloud * 1.25 + stemMask * 0.75 + 0.14, 0.0, 1.0);
  vec3 dotCol = mix(deepTone, vec3(0.84, 0.20, 0.48), 0.35 + 0.65 * uTemp);
  col = mix(col, dotCol, dots * dotMask * (0.48 + 0.35 * uAccent));

  // Деликатные призмы матового стекла (по референсу branch).
  vec2 tile = floor(uv * vec2(12.0, 8.0));
  float tileOn = step(0.88 - 0.10 * uRefraction, hash(tile + 41.0)) * step(0.22, cloud + stemMask);
  col = mix(col, mix(col * 0.94, blushCore, 0.20), tileOn * 0.35 * uRefraction);
  return col;
}

// Метод 3: Многослойные полупрозрачные вуали и оптическое затенение со спектральной кромкой (Референс 1 + GMA 37).
vec3 renderOpticalVeils(vec2 p, vec2 uv, float t, vec3 bg, vec3 primary, vec3 deepTone, vec3 warmAccent) {
  vec3 darkBase = mix(vec3(0.09, 0.13, 0.21), bg, smoothstep(0.18, 0.85, uLuminance) * 0.65);
  vec3 col = mix(darkBase * 1.12, darkBase * 0.82, length(p * 0.65));

  float breath = 1.0 + uPulseAmp * (uPulse - 0.5) * 0.30;
  for (int i = 0; i < 4; ++i) {
    float fi = float(i) / 3.0;
    float xOff = (fi - 0.5) * 0.48 * uSpread;
    float curve = 0.14 * sin(p.y * (2.2 + fi * 0.8) + t * (0.35 + 0.1 * fi) + fi * 1.8) * (0.6 + 0.6 * uWarp);
    float width = (0.34 - 0.05 * fi) * uSpread * breath;
    float taper = smoothstep(0.82, -0.55, p.y);
    float dist = abs(p.x - xOff - curve) - width * (0.35 + 0.65 * taper);
    float blur = 0.03 + 0.14 * (abs(fi - 0.45) + uBlur * 0.45);
    float veil = (1.0 - smoothstep(-blur, blur, dist)) * smoothstep(-0.92, -0.35, p.y) * (1.0 - smoothstep(0.45, 0.88, p.y));
    float rim = exp(-abs(dist) / (0.018 + 0.025 * uSoftness)) * smoothstep(-0.8, 0.6, p.y);

    // Тонкая хроматическая дисперсия на светлых кромках (GMA 37).
    float shift = 0.010 + 0.016 * uRefraction;
    float rimR = exp(-abs(dist - shift) / 0.024);
    float rimB = exp(-abs(dist + shift) / 0.024);
    vec3 spectral = vec3(rimR * 0.55, rim * 0.18, rimB * 0.65) * (0.35 + 0.45 * uAccent) * (1.0 - smoothstep(0.55, 0.9, abs(p.y)));

    vec3 veilTint = mix(deepTone, primary, 0.35 + 0.45 * fi);
    veilTint = mix(veilTint, warmAccent, rim * 0.25);
    col = mix(col, veilTint, clamp(veil * (0.34 + 0.22 * uContrast), 0.0, 0.82));
    col += spectral * 0.42;
  }

  // Мягкое оптическое виньетирование тумана.
  float haze = exp(-dot(p * 0.72, p * 0.72)) * (0.16 + 0.24 * uDepth);
  col = mix(col, mix(primary, vec3(0.85, 0.93, 0.96), 0.5), haze * 0.30);
  return col;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec2 p = (gl_FragCoord.xy - 0.5 * uSize) / uSize.y * 2.0 - uCenter;
  float t = uTime * (0.20 + 0.34 * uMotionSpeed);

  // Общая палитра: жемчужно-молочный свет, чистая бирюза/кобальт и пудрово-розовый/оливковый тёплый акцент.
  vec3 lightPaper = mix(vec3(0.91, 0.94, 0.95), vec3(0.96, 0.94, 0.92), uTemp);
  vec3 deepVelvet = mix(vec3(0.08, 0.13, 0.22), vec3(0.15, 0.12, 0.16), uTemp);
  vec3 bg = mix(deepVelvet, lightPaper, smoothstep(0.12, 0.82, uLuminance));

  vec3 primary = mix(vec3(0.14, 0.56, 0.64), vec3(0.42, 0.62, 0.56), uTemp * 0.7);
  vec3 deepTone = mix(vec3(0.07, 0.22, 0.44), vec3(0.16, 0.34, 0.42), uTemp * 0.6);
  vec3 warmAccent = mix(vec3(0.45, 0.74, 0.82), vec3(0.94, 0.68, 0.78), uTemp);

  vec3 outCol;
  if (uMode == 0) {
    outCol = renderFluidSilk(p, uv, t, bg, primary, deepTone, warmAccent);
  } else if (uMode == 1) {
    outCol = renderFrostedStack(p, uv, t, bg, primary, deepTone, warmAccent);
  } else if (uMode == 2) {
    outCol = renderBotanicalCloud(p, uv, t, bg, primary, deepTone, warmAccent);
  } else {
    outCol = renderOpticalVeils(p, uv, t, bg, primary, deepTone, warmAccent);
  }

  // Деликатное плёночное микро-зерно против бандинга градиентов.
  float grain = (hash(gl_FragCoord.xy + fract(uTime) * 60.0) - 0.5) * uGrain * (0.75 + 0.25 * uActivity);
  color = vec4(clamp(outCol + grain, 0.0, 1.0), 1.0);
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
