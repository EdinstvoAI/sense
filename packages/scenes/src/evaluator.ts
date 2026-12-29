import { PARAMETER_NAMES } from '../../parameters/src/index.js';
import type { ParameterName, SemanticParameters } from '../../parameters/src/index.js';
import { DEFAULT_SCENE_COMPOSITION } from './schema.js';
import type { ProfileId, SceneCompositionV1, SceneEasing, SceneV1 } from './schema.js';

export interface SceneStructuralSignature {
  readonly version: 1;
  readonly profile: ProfileId;
  readonly seed: number;
  readonly composition: SceneCompositionV1;
  readonly rngSamples: readonly number[];
  readonly parameterSnapshots: readonly SemanticParameters[];
}

/**
 * Детерминированный 32-битный PRNG (mulberry32) на базе seed сцены.
 * Гарантирует воспроизводимость псевдослучайной последовательности между движками JS.
 */
export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0);
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function applySceneEasing(easing: SceneEasing, progress: number): number {
  const t = progress <= 0 ? 0 : progress >= 1 ? 1 : progress;
  if (easing === 'linear') return t;
  if (easing === 'smoothstep') return t * t * (3 - 2 * t);
  // ease-in-out (кубическая Эрмитова/синусоидальная S-кривая без перерегулирования)
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Детерминированно вычисляет 11 семантических параметров сцены в момент sessionSeconds.
 * Не хранит и не мутирует состояние между вызовами (чистая функция).
 */
export function evaluateSceneAt(scene: SceneV1, sessionSeconds: number): SemanticParameters {
  const time = Number.isFinite(sessionSeconds) && sessionSeconds > 0 ? sessionSeconds : 0;
  const current: Record<ParameterName, number> = { ...scene.context.parameters };
  const timeline = scene.timeline;
  if (!timeline || timeline.length === 0 || time === 0) {
    return Object.freeze(current);
  }

  for (let i = 0; i < timeline.length; i += 1) {
    const kf = timeline[i];
    if (time < kf.atSeconds) {
      break;
    }
    const endTime = kf.atSeconds + kf.transitionSeconds;
    if (kf.transitionSeconds <= 0 || time >= endTime) {
      for (const name of PARAMETER_NAMES) {
        const target = kf.parameters[name];
        if (target !== undefined) current[name] = target;
      }
      continue;
    }

    const rawProgress = (time - kf.atSeconds) / kf.transitionSeconds;
    const eased = applySceneEasing(kf.easing, rawProgress);
    for (const name of PARAMETER_NAMES) {
      const target = kf.parameters[name];
      if (target !== undefined) {
        const startVal = current[name];
        const interpolated = startVal + (target - startVal) * eased;
        current[name] = interpolated <= 0 ? 0 : interpolated >= 1 ? 1 : interpolated;
      }
    }
    break;
  }

  return Object.freeze(current);
}

/**
 * Вычисляет воспроизводимую математическую сигнатуру структуры сцены
 * (профиль, seed, выборка PRNG и контрольные срезы временной шкалы)
 * для проверки воспроизводимости в заданной погрешности без требования попиксельной идентичности GPU.
 */
export function computeSceneStructuralSignature(scene: SceneV1): SceneStructuralSignature {
  const rng = createSeededRng(scene.seed);
  const rngSamples: number[] = [];
  for (let i = 0; i < 8; i += 1) {
    rngSamples.push(rng());
  }

  const timeline = scene.timeline;
  const horizon = timeline && timeline.length > 0
    ? timeline[timeline.length - 1].atSeconds + timeline[timeline.length - 1].transitionSeconds
    : 60;
  const probeRatios = [0, 0.25, 0.5, 0.75, 1];
  const parameterSnapshots = probeRatios.map((r) => evaluateSceneAt(scene, horizon * r));

  return Object.freeze({
    version: scene.version,
    profile: scene.context.profile,
    seed: scene.seed,
    composition: scene.composition ?? DEFAULT_SCENE_COMPOSITION,
    rngSamples: Object.freeze(rngSamples),
    parameterSnapshots: Object.freeze(parameterSnapshots),
  });
}

export function compareSceneSignatures(
  a: SceneStructuralSignature,
  b: SceneStructuralSignature,
  tolerance = 1e-6,
): boolean {
  if (!Number.isFinite(tolerance) || tolerance < 0) return false;
  if (a.version !== b.version || a.profile !== b.profile || a.seed !== b.seed) return false;
  if (
    a.composition.background !== b.composition.background
    || a.composition.motif !== b.composition.motif
    || a.composition.optics !== b.composition.optics
    || a.composition.instrument !== b.composition.instrument
    || (a.composition.motifCount ?? 1) !== (b.composition.motifCount ?? 1)
  ) {
    return false;
  }
  if (a.rngSamples.length !== b.rngSamples.length) return false;
  if (a.parameterSnapshots.length !== b.parameterSnapshots.length) return false;

  for (let i = 0; i < a.rngSamples.length; i += 1) {
    if (Math.abs(a.rngSamples[i] - b.rngSamples[i]) > tolerance) return false;
  }
  for (let i = 0; i < a.parameterSnapshots.length; i += 1) {
    const pa = a.parameterSnapshots[i];
    const pb = b.parameterSnapshots[i];
    for (const name of PARAMETER_NAMES) {
      if (Math.abs(pa[name] - pb[name]) > tolerance) return false;
    }
  }
  return true;
}
