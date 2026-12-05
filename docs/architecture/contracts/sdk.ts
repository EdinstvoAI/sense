import type { EngineError, EngineState, Result, SessionSeconds } from './core.js';
import type { SemanticParameters } from './parameters.js';
import type { SceneV1 } from './scenes.js';

export type { EngineError, EngineState, Result } from './core.js';
export type { ParameterName, SemanticParameters } from './parameters.js';
export type { ProfileId, SceneV1, SemanticContextV1 } from './scenes.js';

export interface EngineOptions {
  readonly canvas: HTMLCanvasElement;
  readonly quality?: 'adaptive' | 'low' | 'high';
  readonly volume?: number;
}

export interface EngineSnapshot {
  readonly state: EngineState;
  readonly position: SessionSeconds;
  readonly scene: SceneV1 | null;
}

export type EngineEvent =
  | { readonly type: 'state'; readonly snapshot: EngineSnapshot }
  | { readonly type: 'error'; readonly error: EngineError }
  | { readonly type: 'quality'; readonly level: 'low' | 'high' }
  | { readonly type: 'interruption'; readonly source: 'graphics' | 'audio' | 'host' };

export interface Engine {
  // Capture and validate owned data before scheduling any asynchronous work.
  prepare(input: unknown): Promise<Result<void, EngineError>>;
  start(): Promise<Result<void, EngineError>>;
  pause(): Promise<Result<void, EngineError>>;
  resume(): Promise<Result<void, EngineError>>;
  stop(): Promise<Result<void, EngineError>>;
  dispose(): Promise<Result<void, EngineError>>;
  // Copy the values before enqueueing the request, including requests that may be coalesced.
  updateParameters(parameters: SemanticParameters): Promise<Result<void, EngineError>>;
  // A detached, recursively frozen data snapshot.
  snapshot(): EngineSnapshot;
  subscribe(listener: (event: EngineEvent) => void): () => void;
}

export declare function createEngine(options: EngineOptions): Result<Engine, EngineError>;
