import { invalidInput, readOwnFields } from '../../core/src/index.js';
import type { InvalidInput, Result } from '../../core/src/index.js';

export type {
  MutableParameters,
  VariationCoupling,
  VariationScratch,
  VariationSpec,
  VaryingParameterName,
} from './variation.js';
export {
  VARYING_PARAMETER_NAMES,
  boundaryMargin,
  createVariationScratch,
  maxTransitionVariationRate,
  maxVariationRate,
  sampleVariation,
  variationCurve,
  writeEffectiveParameters,
} from './variation.js';

export const PARAMETER_NAMES = Object.freeze([
  'energy', 'valence', 'tension', 'warmth', 'depth', 'density',
  'organic', 'motion', 'complexity', 'rhythm', 'variation',
] as const);

export type ParameterName = typeof PARAMETER_NAMES[number];
export type SemanticParameters = Readonly<Record<ParameterName, number>>;

export function validateSemanticParameters(input: unknown, path = '$'): Result<SemanticParameters, InvalidInput> {
  const fields = readOwnFields(input, PARAMETER_NAMES, path);
  if (!fields.ok) return fields;

  const parameters = {} as Record<ParameterName, number>;
  for (const name of PARAMETER_NAMES) {
    const value = fields.value[name];
    const field = `${path}.${name}`;
    if (typeof value !== 'number') return invalidInput(field, 'expected-number');
    if (!Number.isFinite(value)) return invalidInput(field, 'non-finite');
    if (value < 0 || value > 1) return invalidInput(field, 'out-of-range');
    parameters[name] = value === 0 ? 0 : value;
  }
  return { ok: true, value: Object.freeze(parameters) };
}
