import {
  PROFILE_VARIATION_SPECS,
  createProfileRegistry,
  deriveSeed,
  interpolate,
  writeProfileTargets,
} from '../../packages/profiles/src/index.js';
import type {
  MutableAudioTargets,
  MutableGraphicsTargets,
  ProfileDefinition,
  ProfileSample,
  SpatialFrame,
} from '../../packages/profiles/src/index.js';
import { PARAMETER_NAMES, createVariationScratch, writeEffectiveParameters } from '../../packages/parameters/src/index.js';
import type { ParameterName, SemanticParameters } from '../../packages/parameters/src/index.js';
import type { ProfileId } from '../../packages/scenes/src/index.js';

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

type ParametersBuffer = Record<ParameterName, number>;
type PhaseBuffer = { -readonly [Key in keyof Phases]: Phases[Key] };
type FrameBuffer = { -readonly [Key in keyof SpatialFrame]: SpatialFrame[Key] };

function integratePhase(anchor: number, before: number, after: number, inside: number, weight: number, tail: number): number {
  return anchor + before * inside + (after - before) * weight + after * tail;
}

function writeTrajectory(segment: Trajectory, time: number, effective: ParametersBuffer, phases: PhaseBuffer): void {
  const elapsed = Math.max(0, time - segment.at);
  const inside = Math.min(elapsed, segment.duration);
  const u = segment.duration ? inside / segment.duration : 1;
  const weight = segment.duration * u * u * u * (1 - 0.5 * u);
  const tail = elapsed - inside;
  const from = segment.from;
  const to = segment.to;
  for (const name of PARAMETER_NAMES) effective[name] = interpolate(from[name], to[name], u);
  phases.horizontal = integratePhase(segment.anchor.horizontal,
    0.25 + 0.6 * from.motion, 0.25 + 0.6 * to.motion, inside, weight, tail);
  phases.vertical = integratePhase(segment.anchor.vertical,
    0.2 + 0.31 * from.motion + 0.23 * from.complexity,
    0.2 + 0.31 * to.motion + 0.23 * to.complexity, inside, weight, tail);
  phases.pulse = integratePhase(segment.anchor.pulse,
    0.8 + from.rhythm + from.tension, 0.8 + to.rhythm + to.tension, inside, weight, tail);
}

export function trajectoryAt(segment: Trajectory, time: number) {
  const effective = {} as ParametersBuffer;
  const phases = {} as PhaseBuffer;
  writeTrajectory(segment, time, effective, phases);
  return { effective, phases };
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
    const frame = {} as FrameBuffer;
    writeSpace(p, phase as Phases, frame);
    return frame;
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

function writeSpace(p: SemanticParameters, phase: Phases, out: FrameBuffer): void {
  const swing = 0.05 + 0.18 * p.organic * p.variation;
  out.centerX = Math.sin(phase.horizontal) * swing;
  out.centerY = Math.cos(phase.vertical) * swing;
  out.spread = 0.18 + p.density * 0.52 + p.warmth * 0.15;
  out.depth = p.depth;
  out.activity = 0.6 * p.energy + 0.25 * p.valence + 0.15 * p.tension;
  out.pulse = 0.5 + 0.5 * Math.sin(phase.pulse);
}

interface SoundControls { frequency: number; gain: number; pan: number }

function writeSound(space: SpatialFrame, out: SoundControls): void {
  out.frequency = 105 + 75 * space.activity + 12 * (probePlan.audio.seed / 0x100000000) + 6 * space.pulse;
  out.gain = 0.025 + 0.02 * space.spread + 0.012 * space.pulse;
  out.pan = Math.max(-1, Math.min(1, (space.depth - 0.5) * 0.75 + 2.4 * space.centerX));
}

export function soundControls(space: SpatialFrame): SoundControls {
  const output = {} as SoundControls;
  writeSound(space, output);
  return output;
}

// Рабочие буферы принадлежат конкретному процессору и не выдаются из публичного реестра.
export function createSoundSampler() {
  const effective = {} as ParametersBuffer;
  const phases = {} as PhaseBuffer;
  const frame = {} as FrameBuffer;
  return (segment: Trajectory, time: number, output: SoundControls): void => {
    writeTrajectory(segment, time, effective, phases);
    writeSpace(effective, phases, frame);
    writeSound(frame, output);
  };
}

export interface RichSoundControls extends SoundControls {
  harmonicRichness: number;
  harmonicSpread: number;
  filterCutoffHz: number;
  filterResonance: number;
  textureNoiseGain: number;
  envelopeAttackSec: number;
  envelopeReleaseSec: number;
  pulseDepth: number;
  stereoWidth: number;
  reverbMix: number;
}

export function resolveProfileId(profile: string): ProfileId {
  return Object.hasOwn(PROFILE_VARIATION_SPECS, profile) ? (profile as ProfileId) : 'fluid';
}

function createMatrixSampler(profile: ProfileId, seed: number) {
  const safeProfile = resolveProfileId(profile);
  const baseParams = {} as ParametersBuffer;
  const effective = {} as ParametersBuffer;
  const phases = {} as PhaseBuffer;
  const scratch = createVariationScratch();
  const graphics = {} as MutableGraphicsTargets;
  const audio = {} as MutableAudioTargets;
  const frame = {} as FrameBuffer;
  const snapshot = { frame, graphics, audio, baseParams };
  return (segment: Trajectory, time: number) => {
    writeTrajectory(segment, time, baseParams, phases);
    writeEffectiveParameters(baseParams, PROFILE_VARIATION_SPECS[safeProfile], seed, time, effective, scratch);
    writeSpace(effective, phases, frame);
    writeProfileTargets(safeProfile, effective, graphics, audio);
    return snapshot;
  };
}

export function createGraphicsSampler(profile: ProfileId, seed: number) {
  return createMatrixSampler(profile, seed);
}

export function createRichSoundSampler(profile: ProfileId = 'fluid', seed = probePlan.spatialSeed) {
  const sample = createMatrixSampler(profile, seed);
  const baseSound = {} as SoundControls;
  return (segment: Trajectory, time: number, output: RichSoundControls): void => {
    const { frame, audio } = sample(segment, time);
    writeSound(frame, baseSound);
    output.frequency = audio.baseFrequencyHz;
    output.gain = audio.masterGain;
    output.pan = baseSound.pan;
    output.harmonicRichness = audio.harmonicRichness;
    output.harmonicSpread = audio.harmonicSpread;
    output.filterCutoffHz = audio.filterCutoffHz;
    output.filterResonance = audio.filterResonance;
    output.textureNoiseGain = audio.textureNoiseGain;
    output.envelopeAttackSec = audio.envelopeAttackSec;
    output.envelopeReleaseSec = audio.envelopeReleaseSec;
    output.pulseDepth = audio.pulseDepth;
    output.stereoWidth = audio.stereoWidth;
    output.reverbMix = audio.reverbMix;
  };
}
