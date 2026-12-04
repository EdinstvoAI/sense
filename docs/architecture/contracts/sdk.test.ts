import type { Engine, ProfileId, SceneV1, SemanticParameters } from './sdk.js';

const parameters: SemanticParameters = {
  energy: 0.3,
  valence: 0.6,
  tension: 0.2,
  warmth: 0.5,
  depth: 0.7,
  density: 0.4,
  organic: 0.6,
  motion: 0.5,
  complexity: 0.4,
  rhythm: 0.5,
  variation: 0.2,
};

const profiles: Record<ProfileId, true> = {
  fluid: true,
  geometric: true,
  organic: true,
  atmospheric: true,
  abstract: true,
  particle: true,
  resonance: true,
};

const scene: SceneV1 = { version: 1, context: { version: 1, profile: 'fluid', parameters }, seed: 1 };
declare const engine: Engine;
void engine.prepare(scene);
void profiles;

// @ts-expect-error All 11 parameters are required for an update.
void engine.updateParameters({ energy: 0.5 });
// @ts-expect-error Public scene typing only accepts declared profiles.
const unknownProfile: ProfileId = 'custom';
// @ts-expect-error Public scene typing only accepts supported versions.
const unknownVersion: SceneV1 = { ...scene, version: 2 };
// @ts-expect-error The API returns a read-only snapshot.
engine.snapshot().state = 'running';
// @ts-expect-error The public API does not expose backend objects.
engine.graphics.draw(0);
