import { deriveSeed, interpolate } from '../../packages/profiles/src/index.js';
import type { ProfileDefinition } from '../../packages/profiles/src/index.js';
import { PARAMETER_NAMES } from '../../packages/parameters/src/index.js';
import type { ParameterName, SemanticParameters } from '../../packages/parameters/src/index.js';

export const probeProfile: ProfileDefinition = {
  id: 'fluid',
  revision: 1,
  programs: { graphics: 'probe.field', audio: 'probe.tone' },
  sample({ sessionSeconds, seed, effective: p }) {
    const phase = deriveSeed(seed, 'phase') / 0x100000000 * 2 * Math.PI;
    const drift = phase + sessionSeconds * (0.25 + 0.6 * p.motion);
    const swing = 0.05 + 0.18 * p.organic * p.variation;
    const pulse = 0.5 + 0.5 * Math.sin(phase + sessionSeconds * (0.8 + p.rhythm + p.tension));
    return {
      centerX: Math.sin(drift) * swing,
      centerY: Math.cos(drift * (0.65 + p.complexity * 0.25)) * swing,
      spread: 0.18 + p.density * 0.52 + p.warmth * 0.15,
      depth: p.depth,
      activity: 0.6 * p.energy + 0.25 * p.valence + 0.15 * p.tension,
      pulse,
    };
  },
};

export function sampleTransition(from: SemanticParameters, to: SemanticParameters, progress: number): SemanticParameters {
  const next = {} as Record<ParameterName, number>;
  for (const name of PARAMETER_NAMES) next[name] = interpolate(from[name], to[name], progress);
  return next;
}
