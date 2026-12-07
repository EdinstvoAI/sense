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

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = smoothstep(vec2(0.0), vec2(1.0), fract(p));
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbm(vec2 p) {
  float value = 0.0;
  float amp = 0.55;
  mat2 rot = mat2(0.82, -0.57, 0.57, 0.82);
  for (int i = 0; i < 3; ++i) {
    value += amp * noise2(p);
    p = rot * p * 2.03 + vec2(11.3, 7.1);
    amp *= 0.48;
  }
  return value;
}

// Мягкая композиция полупрозрачных лепестков/слоёв расстояний с оптическим краем.
float petalField(vec2 p, float t, float softness) {
  float r = length(p);
  float angle = atan(p.y, p.x);
  float lobe = (0.10 + 0.08 * uDensity) * sin(angle * (3.0 + floor(uDensity * 2.0)) + t * 0.4) + 0.07 * cos(angle * 5.0 - t * 0.3);
  float d1 = length(p - vec2(-0.18, 0.08) * uSpread) - (0.52 * uSpread + lobe * 0.5);
  float d2 = length(p - vec2(0.24, -0.06) * uSpread) - (0.44 * uSpread - lobe * 0.4);
  float k = 0.25 + 0.45 * softness;
  float h = clamp(0.5 + 0.5 * (d2 - d1) / k, 0.0, 1.0);
  float smin = mix(d2, d1, h) - k * h * (1.0 - h);
  float core = 1.0 - smoothstep(-0.18 - softness * 0.28, 0.24 + softness * 0.32, smin);
  float fold = 0.5 + 0.5 * sin(r * (5.5 + 4.5 * uDensity) - t * 0.7 + angle * 2.0);
  return clamp(core * (0.65 + 0.35 * fold), 0.0, 1.0);
}

// Органическое полупрозрачное ветвление с мягкой глубиной резкости.
float branchField(vec2 p, float t, float softness) {
  float field = 0.0;
  vec2 q = p * vec2(1.0, 0.9) + vec2(0.0, 0.22);
  for (int level = 0; level < 4; ++level) {
    float scale = float(level + 1);
    float sway = 0.05 * sin(t * 0.55 + scale * 1.1);
    q = vec2(abs(q.x) - (0.17 / scale), q.y + 0.18) * mat2(0.91, -0.41 + sway, 0.41 - sway, 0.91);
    float width = (6.5 + scale * 1.4) * (1.15 - 0.55 * softness);
    field += exp(-abs(q.x) * width) * exp(-abs(q.y) * 2.2) * (0.42 / (0.65 + 0.2 * scale));
  }
  return clamp(field, 0.0, 1.0);
}

float evalMethod(vec2 p, float t, float softness, float warp) {
  if (uMode == 0) {
    vec2 q = p * (1.55 + 0.65 * uDensity + 0.4 * uLayers);
    vec2 w1 = vec2(fbm(q + vec2(t * 0.18, -t * 0.12)), fbm(q + vec2(5.2, 1.3) - t * 0.14)) - 0.5;
    float baseWave = fbm(q + w1 * (1.2 + 1.8 * warp) + vec2(0.0, t * 0.15));
    float silk = smoothstep(0.28 - 0.15 * softness, 0.84 + 0.1 * softness, baseWave);
    return silk;
  }
  if (uMode == 1) {
    return petalField(p, t, softness);
  }
  if (uMode == 2) {
    return branchField(p, t, softness);
  }
  float body = petalField(p, t, softness);
  float wave = fbm(p * 2.4 + vec2(t * 0.14, -t * 0.1));
  float rim = pow(clamp(4.0 * body * (1.0 - body), 0.0, 1.0), 1.6);
  float light = clamp(0.62 - 0.28 * p.x + 0.24 * p.y + 0.15 * wave, 0.0, 1.0);
  return clamp(body * light + 0.36 * rim, 0.0, 1.0);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec2 p = (gl_FragCoord.xy - 0.5 * uSize) / uSize.y * 2.0 - uCenter;
  float t = uTime * (0.18 + 0.36 * uMotionSpeed);

  // Деликатное призматическое преломление матового стекла (по референсу branch).
  vec2 cellGrid = floor(uv * vec2(14.0, 9.0));
  float prismMask = smoothstep(0.68, 0.94, hash(cellGrid + 19.0)) * uRefraction * 0.45;
  vec2 prismOffset = (vec2(hash(cellGrid + 3.0), hash(cellGrid + 7.0)) - 0.5) * 0.085 * prismMask;
  vec2 pGlass = p + prismOffset;

  // Три полупрозрачных плана (передний в фокусе, средний и дальний с оптическим размытием DoF).
  float nearLayer = evalMethod(pGlass, t, uSoftness * 0.72, uWarp);
  float midLayer = evalMethod(pGlass * (0.86 - 0.08 * uLayers) + vec2(0.11, -0.07), t * 0.85 + 1.4, min(1.0, uSoftness + 0.22 * uBlur), uWarp * 0.85);
  float farLayer = evalMethod(p * (0.64 - 0.1 * uLayers) - vec2(0.14, 0.12), t * 0.62 + 3.1, min(1.0, uSoftness + 0.45 * uBlur), uWarp * 0.65);

  // Тонкая спектральная кромка (по референсу GMA 37).
  float chromaShift = 0.008 + 0.016 * uRefraction;
  float rimR = evalMethod(pGlass + vec2(chromaShift, 0.0), t, uSoftness * 0.65, uWarp);
  float rimB = evalMethod(pGlass - vec2(chromaShift, 0.0), t, uSoftness * 0.65, uWarp);
  vec3 spectralRim = vec3(max(0.0, rimR - nearLayer), 0.0, max(0.0, rimB - nearLayer)) * (0.55 + 0.6 * uAccent);

  // Палитра: от молочно-кремового / туманного светло-голубого до глубокого кобальта/индиго и бирюзы/оливы.
  vec3 lightPaper = mix(vec3(0.89, 0.92, 0.96), vec3(0.95, 0.93, 0.89), uTemp);
  vec3 deepVelvet = mix(vec3(0.08, 0.12, 0.21), vec3(0.14, 0.13, 0.17), uTemp);
  vec3 bgColor = mix(deepVelvet, lightPaper, smoothstep(0.16, 0.86, uLuminance));

  vec3 cobalt = mix(vec3(0.24, 0.42, 0.76), vec3(0.32, 0.56, 0.72), uTemp * 0.6);
  vec3 tealOlive = mix(vec3(0.28, 0.66, 0.64), vec3(0.49, 0.61, 0.43), uTemp);
  vec3 midTone = mix(cobalt, tealOlive, 0.35 + 0.45 * uPulse);
  vec3 focusTone = mix(vec3(0.14, 0.28, 0.62), vec3(0.22, 0.48, 0.46), uTemp * 0.5 + 0.25 * uPulse);

  float haze = exp(-dot(p * 0.68, p * 0.68)) * (0.28 + 0.42 * uDepth);
  float composite = clamp(
    farLayer * 0.28 + midLayer * 0.40 + nearLayer * (0.48 + 0.25 * uContrast),
    0.0,
    1.0
  );

  float breath = 1.0 + uPulseAmp * (uPulse - 0.5) * 0.45;
  vec3 layered = mix(bgColor, midTone, clamp((haze * 0.35 + farLayer * 0.36 + midLayer * 0.38) * breath, 0.0, 0.85));
  layered = mix(layered, focusTone, clamp(composite * (0.35 + 0.42 * uAccent) * (0.65 + 0.35 * uActivity) * breath, 0.0, 0.88));
  layered += spectralRim * (0.35 + 0.3 * uLuminance);

  // Мягкое плёночное микро-зерно против бандинга градиентов.
  float grain = (hash(gl_FragCoord.xy + fract(uTime) * 60.0) - 0.5) * uGrain;
  color = vec4(clamp(layered + grain, 0.0, 1.0), 1.0);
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
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const loss = gl.getExtension('WEBGL_lose_context');
  let query = null;

  return {
    features: { gpuTimer: Boolean(timer), contextLoss: Boolean(loss) },
    isContextLost: () => gl.isContextLost(),
    loseContext() {
      if (!loss) return false;
      loss.loseContext();
      return true;
    },
    renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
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
