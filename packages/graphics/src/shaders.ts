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
 * Управляется 11 семантическими параметрами, seed и адаптивным уровнем сложности u_complexity (0..2).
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
  p = fract(p * vec2(123.34, 456.21) + u_seed * 0.0001);
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

void main() {
  vec2 uv = (v_uv - 0.5) * vec2(u_resolution.x / max(1.0, u_resolution.y), 1.0);
  float energy = u_sem0.x;
  float valence = u_sem0.y;
  float tension = u_sem0.z;
  float warmth = u_sem0.w;
  float depth = u_sem1.x;
  float density = u_sem1.y;
  float organic = u_sem1.z;
  float motion = u_sem1.w;
  float rhythm = u_sem2.y;

  float t = u_time * (0.25 + motion * 0.85);
  int octaves = u_complexity > 1.5 ? 4 : (u_complexity > 0.5 ? 3 : 2);
  float field = 0.0;
  float amp = 0.55;
  vec2 p = uv * (1.8 + density * 2.2);
  for (int i = 0; i < 4; i++) {
    if (i >= octaves) break;
    field += amp * noise(p + vec2(sin(t + float(i)), cos(t * 0.8 - float(i))) * (0.35 + organic * 0.65));
    p = p * 2.02 + vec2(1.7, 9.2);
    amp *= 0.5;
  }

  float radial = length(uv);
  float pulse = 0.5 + 0.5 * sin(u_time * (1.0 + rhythm * 3.0));
  float veil = smoothstep(0.95 - depth * 0.3, 0.12, radial + (field - 0.5) * (0.4 + tension * 0.4));

  vec3 coolCol = vec3(0.20, 0.46, 0.86);
  vec3 warmCol = vec3(0.94, 0.52, 0.58);
  vec3 tint = mix(coolCol, warmCol, warmth);
  vec3 bg = mix(vec3(0.96, 0.97, 0.99), vec3(0.99, 0.97, 0.96), valence);
  vec3 col = mix(bg, tint * (0.85 + 0.25 * energy + 0.1 * pulse), clamp(veil * (0.45 + 0.45 * energy), 0.0, 0.92));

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
