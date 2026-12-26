import { GRAPHICS_LIMITS } from './types.js';
import type { EngineError, Result, WebGL2LikeContext } from './types.js';

export interface ResourceCounts {
  readonly buffers: number;
  readonly textures: number;
  readonly vaos: number;
}

export interface ResourceManager {
  acquireBuffer(key: string, data: ArrayBufferView): Result<unknown, EngineError>;
  acquireTexture(key: string, width: number, height: number): Result<unknown, EngineError>;
  acquireVao(key: string): Result<unknown, EngineError>;
  releaseBuffer(key: string): void;
  releaseTexture(key: string): void;
  releaseVao(key: string): void;
  counts(): ResourceCounts;
  invalidateOnContextLost(): void;
  disposeAll(): void;
}

/**
 * Менеджер GPU-ресурсов с переиспользованием по ключу, жёсткими лимитами количества/размеров
 * и гарантированным освобождением без накопления ресурсов.
 */
export function createResourceManager(gl: WebGL2LikeContext): ResourceManager {
  const buffers = new Map<string, unknown>();
  const textures = new Map<string, unknown>();
  const vaos = new Map<string, unknown>();

  return {
    acquireBuffer(key: string, data: ArrayBufferView): Result<unknown, EngineError> {
      if (gl.isContextLost()) {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }
      const existing = buffers.get(key);
      if (existing !== undefined) {
        gl.bindBuffer(gl.ARRAY_BUFFER, existing);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        return { ok: true, value: existing };
      }
      if (buffers.size >= GRAPHICS_LIMITS.maxBuffers) {
        return { ok: false, error: { code: 'capacity-exceeded' } };
      }
      const buffer = gl.createBuffer();
      if (!buffer) {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      buffers.set(key, buffer);
      return { ok: true, value: buffer };
    },

    acquireTexture(key: string, width: number, height: number): Result<unknown, EngineError> {
      if (
        !Number.isInteger(width) || !Number.isInteger(height)
        || width < 1 || height < 1
        || width > GRAPHICS_LIMITS.maxTextureDimension
        || height > GRAPHICS_LIMITS.maxTextureDimension
      ) {
        return { ok: false, error: { code: 'capacity-exceeded' } };
      }
      if (gl.isContextLost()) {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }
      const existing = textures.get(key);
      if (existing !== undefined) {
        return { ok: true, value: existing };
      }
      if (textures.size >= GRAPHICS_LIMITS.maxTextures) {
        return { ok: false, error: { code: 'capacity-exceeded' } };
      }
      const texture = gl.createTexture();
      if (!texture) {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }
      gl.bindTexture(gl.TEXTURE_2D, texture);
      textures.set(key, texture);
      return { ok: true, value: texture };
    },

    acquireVao(key: string): Result<unknown, EngineError> {
      if (gl.isContextLost()) {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }
      const existing = vaos.get(key);
      if (existing !== undefined) {
        return { ok: true, value: existing };
      }
      if (vaos.size >= GRAPHICS_LIMITS.maxVaos) {
        return { ok: false, error: { code: 'capacity-exceeded' } };
      }
      const vao = gl.createVertexArray();
      if (!vao) {
        return { ok: false, error: { code: 'subsystem-failed', subsystem: 'graphics', recoverable: true } };
      }
      vaos.set(key, vao);
      return { ok: true, value: vao };
    },

    releaseBuffer(key: string): void {
      const buf = buffers.get(key);
      if (buf === undefined) return;
      buffers.delete(key);
      if (!gl.isContextLost()) gl.deleteBuffer(buf);
    },

    releaseTexture(key: string): void {
      const tex = textures.get(key);
      if (tex === undefined) return;
      textures.delete(key);
      if (!gl.isContextLost()) gl.deleteTexture(tex);
    },

    releaseVao(key: string): void {
      const vao = vaos.get(key);
      if (vao === undefined) return;
      vaos.delete(key);
      if (!gl.isContextLost()) gl.deleteVertexArray(vao);
    },

    counts(): ResourceCounts {
      return Object.freeze({
        buffers: buffers.size,
        textures: textures.size,
        vaos: vaos.size,
      });
    },

    invalidateOnContextLost(): void {
      buffers.clear();
      textures.clear();
      vaos.clear();
    },

    disposeAll(): void {
      const lost = gl.isContextLost();
      if (!lost) {
        for (const vao of vaos.values()) gl.deleteVertexArray(vao);
        for (const buf of buffers.values()) gl.deleteBuffer(buf);
        for (const tex of textures.values()) gl.deleteTexture(tex);
      }
      vaos.clear();
      buffers.clear();
      textures.clear();
    },
  };
}
