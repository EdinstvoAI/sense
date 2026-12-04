import type { SemanticParameters } from './parameters.js';

export type ProfileId = 'fluid' | 'geometric' | 'organic' | 'atmospheric'
  | 'abstract' | 'particle' | 'resonance';

export interface SemanticContextV1 {
  readonly version: 1;
  readonly profile: ProfileId;
  readonly parameters: SemanticParameters;
}

export interface SceneV1 {
  readonly version: 1;
  readonly context: SemanticContextV1;
  // Deterministic seed. The decoder accepts only unsigned 32-bit integers.
  readonly seed: number;
}
