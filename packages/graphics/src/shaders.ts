import { GRAPHICS_LIMITS } from './types.js';
import type { EngineError, Result, WebGL2LikeContext } from './types.js';

export interface TrustedShaderSource {
  readonly id: string;
  readonly vertex: string;
  readonly fragment: string;
  readonly uniforms: readonly string[];
}

export interface CompiledShaderProgram {
  readonly id: string;
  readonly program: unknown;
  readonly uniforms: Readonly<Record<string, unknown>>;
}

export interface ShaderManager {
  hasTrustedProgram(programId: string): boolean;
  precompile(programId: string): Result<CompiledShaderProgram, EngineError>;
  get(programId: string): CompiledShaderProgram | null;
  activeCount(): number;
  invalidateOnContextLost(): void;
  disposeAll(): void;
}

const FOUNDATION_VERTEX_GLSL = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

/**
 * Доверенный процедурный GLSL ES 3.00 шейдер фундамента графической подсистемы.
 * Многослойные domain-warped шёлковые вуали с оптическим затемнением, тонкой хроматической
 * дисперсией на краях, мягкой органической зернистостью и адаптивной сложностью u_complexity (0..2).
 */
const FOUNDATION_FRAGMENT_GLSL = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform float u_time;
uniform float u_seed;
uniform float u_complexity;
uniform vec2 u_resolution;
uniform vec4 u_sem0; // energy, valence, tension, warmth
uniform vec4 u_sem1; // depth, density, organic, motion
uniform vec4 u_sem2; // complexity, rhythm, variation, reserved

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7) + vec2(u_seed * 0.0013, u_seed * 0.0029));
  p += dot(p, p + 34.45);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p, int octaves) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    if (i >= octaves) break;
    v += a * vnoise(p);
    p = rot * p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

// Слой шёлковой вуали с domain warping и оптическим градиентом глубины.
float silkLayer(vec2 p, float t, float organic, float density, int octaves, float layerOffset) {
  vec2 q = vec2(
    fbm(p + vec2(0.0, layerOffset) + vec2(t * 0.18, -t * 0.12), octaves),
    fbm(p + vec2(5.2, 1.3 + layerOffset) + vec2(-t * 0.14, t * 0.16), octaves)
  );
  vec2 r = p + (q - 0.5) * (0.95 + organic * 0.85);
  float ridge = fbm(r * (1.25 + density * 0.75) + vec2(t * 0.09, -t * 0.07), octaves);
  // Мягкие складки шёлка без резкой грязи.
  float fold = sin((r.y * 3.2 + ridge * 4.6 + layerOffset) * 1.45) * 0.5 + 0.5;
  float veil = smoothstep(0.18, 0.88, mix(ridge, fold, 0.52));
  return veil;
}

void main() {
  float aspect = u_resolution.x / max(1.0, u_resolution.y);
  vec2 uv = (v_uv - 0.5) * vec2(aspect, 1.0);

  float energy = u_sem0.x;
  float valence = u_sem0.y;
  float tension = u_sem0.z;
  float warmth = u_sem0.w;
  float depth = u_sem1.x;
  float density = u_sem1.y;
  float organic = u_sem1.z;
  float motion = u_sem1.w;
  float rhythm = u_sem2.y;

  int octaves = u_complexity > 1.5 ? 5 : (u_complexity > 0.5 ? 4 : 3);
  float t = u_time * (0.22 + motion * 0.65);
  float breathe = 0.5 + 0.5 * sin(u_time * (0.65 + rhythm * 1.8));

  // Мягкий оптический параллакс (отъезд/глубина слоёв без пустых краёв).
  float zoom = 1.15 + depth * 0.45 - breathe * 0.06;
  vec2 p0 = uv * zoom;

  // 3 разнесённых по глубине шёлковых слоя + тонкая хроматическая дисперсия на кромке.
  float disp = (0.008 + tension * 0.016) * (0.5 + 0.5 * length(uv));
  float sR = silkLayer(p0 + vec2(disp, 0.0), t, organic, density, octaves, 0.0);
  float sG = silkLayer(p0, t, organic, density, octaves, 0.0);
  float sB = silkLayer(p0 - vec2(disp, 0.0), t, organic, density, octaves, 0.0);

  float midLayer = silkLayer(p0 * 1.38 + vec2(0.4, -0.3), t * 1.15, organic, density, max(2, octaves - 1), 2.4);
  float deepLayer = silkLayer(p0 * 0.72 + vec2(-0.25, 0.35), t * 0.75, organic, density, max(2, octaves - 1), 5.1);

  // Оптическое затемнение в глубине складок (как матовое стекло / акварельный шёлк).
  float radial = length(uv * vec2(0.85, 1.05));
  float focusMask = smoothstep(1.25, 0.08, radial * (0.95 - depth * 0.2));
  float opticalVeil = clamp((sG * 0.52 + midLayer * 0.30 + deepLayer * 0.28) * (0.65 + 0.35 * focusMask), 0.0, 1.0);

  // Чистые художественные палитры по референсам:
  // холодный кобальт/индиго -> бирюзовый туман -> тёплый акварельный розовый/коралл.
  vec3 cobaltDeep = vec3(0.06, 0.16, 0.56);
  vec3 cobaltSoft = vec3(0.32, 0.54, 0.94);
  vec3 tealDeep = vec3(0.05, 0.38, 0.46);
  vec3 tealSoft = vec3(0.44, 0.80, 0.76);
  vec3 roseDeep = vec3(0.82, 0.30, 0.48);
  vec3 roseSoft = vec3(0.98, 0.70, 0.80);

  float w1 = smoothstep(0.0, 0.55, warmth);
  float w2 = smoothstep(0.45, 1.0, warmth);
  vec3 deepCol = mix(mix(cobaltDeep, tealDeep, w1), roseDeep, w2);
  vec3 softCol = mix(mix(cobaltSoft, tealSoft, w1), roseSoft, w2);

  // Молочно-светлый бумажный/воздушный фон с лёгким оттенком valence.
  vec3 paperBg = mix(vec3(0.95, 0.96, 0.99), vec3(0.99, 0.97, 0.96), valence);

  // Композиция слоёв с тонкой хроматической каймой (sR/sG/sB).
  vec3 chromaVeil = vec3(sR, sG, sB);
  vec3 pigment = mix(softCol, deepCol, smoothstep(0.30, 0.92, opticalVeil));
  float alpha = clamp(opticalVeil * (0.58 + 0.34 * energy) + deepLayer * 0.14, 0.0, 0.94);

  vec3 col = mix(paperBg, pigment, alpha);
  // Тонкий оптический блик на гребнях шёлка + хроматический ореол по краю.
  float crest = smoothstep(0.62, 0.94, midLayer) * (0.14 + 0.14 * energy);
  col = mix(col, vec3(1.0, 0.99, 1.0), crest * 0.65);
  col += (chromaVeil - vec3(sG)) * (0.14 + tension * 0.16);

  // Деликатная органическая акварельная зернистость (stippling / paper grain).
  float grain = (hash21(gl_FragCoord.xy + fract(u_time) * 13.0) - 0.5) * (0.022 + organic * 0.018);
  col = clamp(col + grain, 0.0, 1.0);

  outColor = vec4(col, 1.0);
}
`;

const FOUNDATION_UNIFORMS = Object.freeze([
  'u_time',
  'u_seed',
  'u_complexity',
  'u_resolution',
  'u_sem0',
  'u_sem1',
  'u_sem2',
] as const);

export const FOUNDATION_SHADER_ID = 'sense.graphics.foundation.v1';

/**
 * Замкнутый реестр доверенных шейдеров. Произвольные/недоверенные GLSL-исходники запрещены.
 */
export const TRUSTED_SHADER_CATALOG: Readonly<Record<string, TrustedShaderSource>> = Object.freeze({
  [FOUNDATION_SHADER_ID]: Object.freeze({
    id: FOUNDATION_SHADER_ID,
    vertex: FOUNDATION_VERTEX_GLSL,
    fragment: FOUNDATION_FRAGMENT_GLSL,
    uniforms: FOUNDATION_UNIFORMS,
  }),
});

export function isTrustedShaderProgram(programId: string): boolean {
  return Object.hasOwn(TRUSTED_SHADER_CATALOG, programId);
}

/**
 * Менеджер шейдеров с белым списком доверенных программ, предварительной компиляцией,
 * кэшированием uniform-локаций и гарантированным освобождением ресурсов при ошибках.
 */
export function createShaderManager(
  gl: WebGL2LikeContext,
  catalog: Readonly<Record<string, TrustedShaderSource>> = TRUSTED_SHADER_CATALOG,
): ShaderManager {
  const compiled = new Map<string, CompiledShaderProgram>();

  function compileStage(type: number, source: string): Result<unknown, EngineError> {
    if (source.length > GRAPHICS_LIMITS.maxShaderSourceBytes) {
      return { ok: false, error: { code: 'capacity-exceeded' } };
    }
    const shader = gl.createShader(type);
    if (!shader) {
      return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: false } };
    }
    return { ok: true, value: shader };
  }

  return {
    hasTrustedProgram(programId: string): boolean {
      return Object.hasOwn(catalog, programId);
    },

    precompile(programId: string): Result<CompiledShaderProgram, EngineError> {
      if (!Object.hasOwn(catalog, programId)) {
        return {
          ok: false,
          error: { code: 'profile-program-unavailable', output: 'graphics', programId },
        };
      }
      const existing = compiled.get(programId);
      if (existing) {
        return { ok: true, value: existing };
      }
      if (compiled.size >= GRAPHICS_LIMITS.maxShaders) {
        return { ok: false, error: { code: 'capacity-exceeded' } };
      }
      if (gl.isContextLost()) {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }

      const spec = catalog[programId];
      const vert = compileStage(gl.VERTEX_SHADER, spec.vertex);
      if (!vert.ok) return vert;

      const frag = compileStage(gl.FRAGMENT_SHADER, spec.fragment);
      if (!frag.ok) {
        gl.deleteShader(vert.value);
        return frag;
      }

      const program = gl.createProgram();
      if (!program) {
        gl.deleteShader(vert.value);
        gl.deleteShader(frag.value);
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }

      gl.attachShader(program, vert.value);
      gl.attachShader(program, frag.value);
      gl.linkProgram(program);
      // Промежуточные объекты шейдеров освобождаются сразу после линковки.
      gl.deleteShader(vert.value);
      gl.deleteShader(frag.value);

      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program);
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: false } };
      }

      const uniforms: Record<string, unknown> = {};
      for (const name of spec.uniforms) {
        uniforms[name] = gl.getUniformLocation(program, name);
      }

      const entry: CompiledShaderProgram = Object.freeze({
        id: programId,
        program,
        uniforms: Object.freeze(uniforms),
      });
      compiled.set(programId, entry);
      return { ok: true, value: entry };
    },

    get(programId: string): CompiledShaderProgram | null {
      return compiled.get(programId) ?? null;
    },

    activeCount(): number {
      return compiled.size;
    },

    invalidateOnContextLost(): void {
      compiled.clear();
    },

    disposeAll(): void {
      const lost = gl.isContextLost();
      for (const entry of compiled.values()) {
        if (!lost) {
          gl.deleteProgram(entry.program);
        }
      }
      compiled.clear();
    },
  };
}
