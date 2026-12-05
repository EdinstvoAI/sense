import type { SemanticContextV1 } from '../../../packages/scenes/src/index.js';
export type { ProfileId, SemanticContextV1 } from '../../../packages/scenes/src/index.js';

export interface SceneV1 {
  readonly version: 1;
  readonly context: SemanticContextV1;
  // Deterministic seed. The decoder accepts only unsigned 32-bit integers.
  readonly seed: number;
}
