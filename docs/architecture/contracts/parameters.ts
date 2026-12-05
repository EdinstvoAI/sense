import type { SessionSeconds } from './core.js';

export type ParameterName = 'energy' | 'valence' | 'tension' | 'warmth' | 'depth'
  | 'density' | 'organic' | 'motion' | 'complexity' | 'rhythm' | 'variation';

export type SemanticParameters = Readonly<Record<ParameterName, number>>;

export interface ParameterTransition {
  readonly at: SessionSeconds;
  readonly duration: SessionSeconds;
  readonly from: SemanticParameters;
  readonly to: SemanticParameters;
}
