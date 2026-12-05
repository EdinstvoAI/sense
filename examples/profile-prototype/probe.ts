import { createProfileRegistry, deriveSeed, interpolate } from '../../packages/profiles/src/index.js';
import type { ProfileDefinition, ProfileSample, SpatialFrame } from '../../packages/profiles/src/index.js';
import { PARAMETER_NAMES } from '../../packages/parameters/src/index.js';
import type { ParameterName, SemanticParameters } from '../../packages/parameters/src/index.js';

const turn = 2 * Math.PI;
type Phases = { readonly horizontal: number; readonly vertical: number; readonly pulse: number };

export interface Trajectory {
  readonly at: number;
  readonly duration: number;
  readonly from: SemanticParameters;
  readonly to: SemanticParameters;
  readonly anchor: Phases;
}

function initialPhases(seed: number): Phases {
  const phase = deriveSeed(seed, 'phase') / 0x100000000 * turn;
  return { horizontal: phase, vertical: phase * 0.75, pulse: phase };
}

export function phaseRates(parameters: SemanticParameters): Phases {
  return {
    horizontal: 0.25 + 0.6 * parameters.motion,
    vertical: 0.2 + 0.31 * parameters.motion + 0.23 * parameters.complexity,
    pulse: 0.8 + parameters.rhythm + parameters.tension,
  };
}

export function initialTrajectory(seed: number, parameters: SemanticParameters): Trajectory {
  return { at: 0, duration: 0, from: parameters, to: parameters, anchor: initialPhases(seed) };
}

export function sampleTransition(from: SemanticParameters, to: SemanticParameters, progress: number): SemanticParameters {
  const next = {} as Record<ParameterName, number>;
  for (const name of PARAMETER_NAMES) next[name] = interpolate(from[name], to[name], progress);
  return next;
}

export function trajectoryAt(segment: Trajectory, time: number) {
  const elapsed = Math.max(0, time - segment.at);
  const inside = Math.min(elapsed, segment.duration);
  const u = segment.duration ? inside / segment.duration : 1;
  // Интеграл smoothstep(u) равен u³ − u⁴/2.
  const integratedWeight = segment.duration * u * u * u * (1 - 0.5 * u);
  const before = phaseRates(segment.from);
  const after = phaseRates(segment.to);
  const tail = elapsed - inside;
  const integrate = (name: keyof Phases) => segment.anchor[name]
    + before[name] * inside + (after[name] - before[name]) * integratedWeight + after[name] * tail;
  return {
    effective: segment.duration && u < 1 ? sampleTransition(segment.from, segment.to, u) : segment.to,
    phases: { horizontal: integrate('horizontal'), vertical: integrate('vertical'), pulse: integrate('pulse') },
  };
}

export function prepareTransition(from: Trajectory, at: number, to: SemanticParameters, duration: number): Trajectory {
  const { effective, phases } = trajectoryAt(from, at);
  return { at, duration, from: effective, to, anchor: phases };
}

export const probeProfile: ProfileDefinition = {
  id: 'fluid',
  revision: 2,
  programs: { graphics: 'probe.field', audio: 'probe.tone' },
  sample({ sessionSeconds, seed, effective: p, phases }) {
    const phase = phases ?? trajectoryAt(initialTrajectory(seed, p), sessionSeconds).phases;
    const swing = 0.05 + 0.18 * p.organic * p.variation;
    return {
      centerX: Math.sin(phase.horizontal) * swing,
      centerY: Math.cos(phase.vertical) * swing,
      spread: 0.18 + p.density * 0.52 + p.warmth * 0.15,
      depth: p.depth,
      activity: 0.6 * p.energy + 0.25 * p.valence + 0.15 * p.tension,
      pulse: 0.5 + 0.5 * Math.sin(phase.pulse),
    };
  },
};

export const base: SemanticParameters = Object.freeze({
  energy: 0.25, valence: 0.57, tension: 0.18, warmth: 0.7, depth: 0.72, density: 0.45,
  organic: 0.7, motion: 0.35, complexity: 0.42, rhythm: 0.45, variation: 0.3,
});
export const next: SemanticParameters = Object.freeze({
  energy: 0.65, valence: 0.72, tension: 0.35, warmth: 0.5, depth: 0.55, density: 0.7,
  organic: 0.45, motion: 0.6, complexity: 0.55, rhythm: 0.67, variation: 0.6,
});

const registry = createProfileRegistry({ graphics: (id) => id === 'probe.field', audio: (id) => id === 'probe.tone' });
const scene = { version: 1, seed: 13605, context: { version: 1, profile: 'fluid', parameters: base } } as const;
const registered = registry.register(probeProfile);
const definition = registry.resolve(scene.context.profile);
const plan = registry.plan(scene);
if (!registered.ok || !definition.ok || !plan.ok) throw new Error('Пробный профиль недоступен.');

export const probePlan = plan.value;
const sampleRegistered = definition.value.sample;

export function sampleSpace(segment: Trajectory, time: number) {
  const input: ProfileSample = { seed: probePlan.spatialSeed, sessionSeconds: time, ...trajectoryAt(segment, time) };
  const result = sampleRegistered(input);
  if (!result.ok) throw new Error('Профиль вернул некорректный пространственный кадр.');
  return result.value;
}

export function soundControls(space: SpatialFrame) {
  return {
    frequency: 105 + 75 * space.activity + 12 * (probePlan.audio.seed / 0x100000000) + 6 * space.pulse,
    gain: 0.025 + 0.02 * space.spread + 0.012 * space.pulse,
    pan: Math.max(-1, Math.min(1, (space.depth - 0.5) * 0.75 + 2.4 * space.centerX)),
  };
}
