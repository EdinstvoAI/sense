import type { SessionSeconds } from './core.js';

import type { SemanticParameters } from '../../../packages/parameters/src/index.js';
export type { ParameterName, SemanticParameters } from '../../../packages/parameters/src/index.js';

export interface ParameterTransition {
  readonly at: SessionSeconds;
  readonly duration: SessionSeconds;
  readonly from: SemanticParameters;
  readonly to: SemanticParameters;
}
