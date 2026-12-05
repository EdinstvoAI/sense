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
uniform uint uSeed;
uniform int uMode;
out vec4 color;

float hash(vec2 p) {
  uvec2 cell = uvec2(ivec2(p));
  uint n = (cell.x * 1597334677u) ^ (cell.y * 3812015801u) ^ uSeed;
  n ^= n >> 16u;
  n *= 0x7feb352du;
  return float(n & 0x00ffffffu) / 16777215.0;
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = smoothstep(vec2(0), vec2(1), fract(p));
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

float circles(vec2 p) {
  float a = length(p) - uSpread;
  float b = length(p - vec2(0.27, 0.14)) - 0.42 * uSpread;
  return 1.0 - smoothstep(-0.2, 0.21, min(a, b));
}

float branch(vec2 p) {
  float field = 0.0;
  for (int level = 0; level < 4; ++level) {
    float scale = float(level + 1);
    p = vec2(abs(p.x) - 0.19 / scale, p.y + 0.19) * mat2(0.91, -0.41, 0.41, 0.91);
    field += exp(-abs(p.x) * (8.0 + scale)) * exp(-abs(p.y) * 2.6) / 2.8;
  }
  return field;
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uSize) / uSize.y * 2.0 - uCenter;
  float time = uTime * 0.12;
  float field;
  if (uMode == 0) {
    vec2 warp = vec2(noise2(p * 2.1 + time), noise2(p * 2.1 - time + 12.0)) - 0.5;
    field = noise2((p + warp * uSpread) * 3.2 + vec2(0.0, time));
  } else if (uMode == 1) {
    field = circles(p);
  } else if (uMode == 2) {
    field = branch(p);
  } else {
    float body = circles(p);
    float rim = pow(clamp(4.0 * body * (1.0 - body), 0.0, 1.0), 2.0);
    float light = clamp(0.58 - 0.27 * p.x + 0.2 * p.y, 0.0, 1.0);
    field = body * light + 0.3 * rim;
  }
  float haze = exp(-dot(p * 0.72, p * 0.72)) * (0.25 + 0.4 * uDepth);
  vec3 lavender = vec3(0.62, 0.57, 0.78);
  vec3 mint = vec3(0.51, 0.76, 0.72);
  vec3 accent = mix(lavender, mint, uPulse * 0.65);
  vec3 outputColor = mix(vec3(0.11, 0.13, 0.22), accent,
    clamp(haze * 0.45 + field * (0.34 + 0.27 * uActivity), 0.0, 0.85));
  color = vec4(outputColor, 1.0);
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
  const names = ['Size', 'Center', 'Time', 'Spread', 'Depth', 'Pulse', 'Activity', 'Seed', 'Mode'];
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
    draw(time, frame, seed, mode) {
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
