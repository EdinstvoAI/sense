import type {
  AdapterNotice,
  EngineError,
  GraphicsBackend,
  LayerStackV1,
  OperationContext,
  OperationScope,
  ParameterTransition,
  ParameterUpdate,
  PreparedGraphics,
  ProfilePlan,
  Result,
  RgbColor,
  SemanticParameters,
  SessionSeconds,
  SessionStart,
  ShapePrimitiveKind,
  VisualEffectsV1,
  VisualLayerKind,
  VisualLayerV1,
  VisualThemeV1,
} from '../../runtime/src/index.js';

export type {
  AdapterNotice,
  EngineError,
  GraphicsBackend,
  LayerStackV1,
  OperationContext,
  OperationScope,
  ParameterTransition,
  ParameterUpdate,
  PreparedGraphics,
  ProfilePlan,
  Result,
  RgbColor,
  SemanticParameters,
  SessionSeconds,
  SessionStart,
  ShapePrimitiveKind,
  VisualEffectsV1,
  VisualLayerKind,
  VisualLayerV1,
  VisualThemeV1,
};

export const GRAPHICS_LIMITS = Object.freeze({
  maxShaders: 16,
  maxBuffers: 32,
  maxTextures: 16,
  maxVaos: 16,
  maxTextureDimension: 2048,
  maxShaderSourceBytes: 32_768,
  minResolutionScale: 0.5,
  maxResolutionScale: 2.0,
  maxComplexityTier: 2,
} as const);

export type GraphicsBackendKind = 'webgl2' | 'css-fallback';
export type QualityTier = 'high' | 'medium' | 'low' | 'fallback-css';

export const VISUAL_BACKGROUND_IDS = Object.freeze([
  'silk-veil',
  'mist-field',
  'frosted-glass',
  'deep-bloom',
] as const);

export type VisualBackgroundId = typeof VISUAL_BACKGROUND_IDS[number];

export const VISUAL_MOTIF_IDS = Object.freeze([
  'none',
  'botanical-bloom',
  'optical-mist',
  'infinite-glass',
  'pastel-smoke',
] as const);

export type VisualMotifId = typeof VISUAL_MOTIF_IDS[number];

export const VISUAL_OPTICS_IDS = Object.freeze([
  'paper-grain',
  'chromatic-veil',
  'frosted-bloom',
  'clean-light',
] as const);

export type VisualOpticsId = typeof VISUAL_OPTICS_IDS[number];

export interface VisualComposition {
  readonly background: VisualBackgroundId;
  readonly motif: VisualMotifId;
  readonly optics: VisualOpticsId;
  readonly motifCount: number;
  readonly theme?: VisualThemeV1 | null;
  readonly effects?: VisualEffectsV1 | null;
  readonly layers?: LayerStackV1 | null;
}

export const DEFAULT_VISUAL_COMPOSITION: VisualComposition = Object.freeze({
  background: 'silk-veil',
  motif: 'none',
  optics: 'paper-grain',
  motifCount: 1,
});

export interface QualityProfile {
  readonly tier: QualityTier;
  readonly resolutionScale: number;
  readonly targetFps: number;
  readonly complexityTier: 0 | 1 | 2;
}

export interface GraphicsCapabilities {
  readonly webgl2: boolean;
  readonly maxTextureSize: number;
  readonly maxFragmentUniformVectors: number;
  readonly devicePixelRatio: number;
  readonly reducedMotion: boolean;
}

export interface GraphicsTelemetry {
  readonly backendKind: GraphicsBackendKind;
  readonly qualityTier: QualityTier;
  readonly composition: VisualComposition;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly resolutionScale: number;
  readonly targetFps: number;
  readonly complexityTier: 0 | 1 | 2;
  readonly activeShaders: number;
  readonly activeBuffers: number;
  readonly activeTextures: number;
  readonly activeVaos: number;
  readonly drawCalls: number;
  readonly skippedFrames: number;
  readonly contextLosses: number;
  readonly contextRecoveries: number;
  readonly lastFrameMs: number;
}

/**
 * Минимальный структурный интерфейс WebGL2-контекста.
 * Совместим со стандартным браузерным WebGL2RenderingContext без зависимости от lib.dom.
 */
export interface WebGL2LikeContext {
  readonly VERTEX_SHADER: number;
  readonly FRAGMENT_SHADER: number;
  readonly COMPILE_STATUS: number;
  readonly LINK_STATUS: number;
  readonly ARRAY_BUFFER: number;
  readonly STATIC_DRAW: number;
  readonly FLOAT: number;
  readonly TRIANGLES: number;
  readonly COLOR_BUFFER_BIT: number;
  readonly TEXTURE_2D: number;
  readonly RGBA: number;
  readonly UNSIGNED_BYTE: number;
  readonly MAX_TEXTURE_SIZE: number;
  readonly MAX_FRAGMENT_UNIFORM_VECTORS: number;

  createShader(type: number): unknown;
  shaderSource(shader: unknown, source: string): void;
  compileShader(shader: unknown): void;
  getShaderParameter(shader: unknown, pname: number): unknown;
  getShaderInfoLog(shader: unknown): string | null;
  deleteShader(shader: unknown): void;

  createProgram(): unknown;
  attachShader(program: unknown, shader: unknown): void;
  linkProgram(program: unknown): void;
  getProgramParameter(program: unknown, pname: number): unknown;
  getProgramInfoLog(program: unknown): string | null;
  deleteProgram(program: unknown): void;
  useProgram(program: unknown): void;

  getUniformLocation(program: unknown, name: string): unknown;
  uniform1f(location: unknown, v0: number): void;
  uniform2f(location: unknown, v0: number, v1: number): void;
  uniform4f(location: unknown, v0: number, v1: number, v2: number, v3: number): void;

  createBuffer(): unknown;
  bindBuffer(target: number, buffer: unknown): void;
  bufferData(target: number, data: ArrayBufferView, usage: number): void;
  deleteBuffer(buffer: unknown): void;

  createTexture(): unknown;
  bindTexture(target: number, texture: unknown): void;
  deleteTexture(texture: unknown): void;

  createVertexArray(): unknown;
  bindVertexArray(array: unknown): void;
  enableVertexAttribArray(index: number): void;
  vertexAttribPointer(
    index: number,
    size: number,
    type: number,
    normalized: boolean,
    stride: number,
    offset: number,
  ): void;
  deleteVertexArray(array: unknown): void;

  viewport(x: number, y: number, width: number, height: number): void;
  clearColor(red: number, green: number, blue: number, alpha: number): void;
  clear(mask: number): void;
  drawArrays(mode: number, first: number, count: number): void;
  isContextLost(): boolean;
  getParameter(pname: number): unknown;
}

/**
 * Поверхность для облегчённого аварийного CSS-fallback при отсутствии WebGL2.
 */
export interface CssFallbackSurface {
  setStyle(property: string, value: string): void;
  clear(): void;
}
