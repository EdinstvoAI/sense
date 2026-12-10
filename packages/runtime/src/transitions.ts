import type { EngineError, Result, SessionSeconds } from '../../core/src/index.js';
import { PARAMETER_NAMES } from '../../parameters/src/index.js';
import type { MutableParameters, SemanticParameters } from '../../parameters/src/index.js';
import type { OutputKind, ParameterTransition } from './types.js';

export const DEFAULT_TRANSITION_HISTORY_CAPACITY = 16;

export interface AppliedTransition {
  readonly sequence: number;
  readonly transition: ParameterTransition;
}

export interface TransitionHistory {
  readonly capacity: number;
  initialize(initialParameters: SemanticParameters, at?: SessionSeconds): void;
  recordApplied(sequence: number, transition: ParameterTransition): Result<void, EngineError>;
  acknowledgeConsumed(output: OutputKind, sequence: number): number;
  sampleAt(sessionSeconds: SessionSeconds, output: MutableParameters): boolean;
  latestSequence(): number;
  size(): number;
  clear(): void;
}

function smoothstep(from: number, to: number, progress: number): number {
  if (progress <= 0) return from;
  if (progress >= 1) return to;
  const u = progress * progress * (3 - 2 * progress);
  return from + (to - from) * u;
}

/**
 * Ограниченное хранилище применённых переходов параметров.
 * Позволяет графике и звуку независимо восстанавливать единую траекторию после пропуска кадров
 * без аллокаций в горячем цикле, и освобождает старые переходы после подтверждения обоих выходов.
 */
export function createTransitionHistory(capacity = DEFAULT_TRANSITION_HISTORY_CAPACITY): TransitionHistory {
  const safeCapacity = Number.isSafeInteger(capacity) && capacity >= 2 ? capacity : DEFAULT_TRANSITION_HISTORY_CAPACITY;
  const entries: AppliedTransition[] = [];
  let consumedAudio = 0;
  let consumedGraphics = 0;

  function prune(): number {
    const safeMin = Math.min(consumedAudio, consumedGraphics);
    if (entries.length <= 1 || safeMin <= 0) return 0;
    // Оставляем самую последнюю запись с sequence <= safeMin как опорную базу, удаляя всё старше неё.
    let anchorIndex = 0;
    for (let i = 0; i < entries.length; i += 1) {
      if (entries[i].sequence <= safeMin) {
        anchorIndex = i;
      } else {
        break;
      }
    }
    if (anchorIndex <= 0) return 0;
    entries.splice(0, anchorIndex);
    return anchorIndex;
  }

  return {
    capacity: safeCapacity,

    initialize(initialParameters: SemanticParameters, at: SessionSeconds = 0): void {
      entries.length = 0;
      consumedAudio = 0;
      consumedGraphics = 0;
      entries.push(Object.freeze({
        sequence: 0,
        transition: Object.freeze({
          at,
          duration: 0,
          from: initialParameters,
          to: initialParameters,
        }),
      }));
    },

    recordApplied(sequence: number, transition: ParameterTransition): Result<void, EngineError> {
      if (
        !Number.isSafeInteger(sequence) || sequence < 1
        || !Number.isFinite(transition.at) || transition.at < 0
        || !Number.isFinite(transition.duration) || transition.duration < 0
      ) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      const last = entries.length > 0 ? entries[entries.length - 1] : null;
      if (last && (sequence <= last.sequence || transition.at < last.transition.at)) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      if (entries.length >= safeCapacity) {
        return { ok: false, error: { code: 'capacity-exceeded' } };
      }
      entries.push(Object.freeze({ sequence, transition }));
      return { ok: true, value: undefined };
    },

    acknowledgeConsumed(output: OutputKind, sequence: number): number {
      if (!Number.isSafeInteger(sequence) || sequence < 0) return 0;
      if (output === 'audio') {
        if (sequence > consumedAudio) consumedAudio = sequence;
      } else if (sequence > consumedGraphics) {
        consumedGraphics = sequence;
      }
      return prune();
    },

    sampleAt(sessionSeconds: SessionSeconds, output: MutableParameters): boolean {
      if (entries.length === 0) return false;
      const t = Number.isFinite(sessionSeconds) ? sessionSeconds : 0;
      // Находим последний применённый переход, начавшийся в момент <= t.
      let active = entries[0];
      for (let i = 1; i < entries.length; i += 1) {
        if (entries[i].transition.at <= t) {
          active = entries[i];
        } else {
          break;
        }
      }
      const { at, duration, from, to } = active.transition;
      const progress = duration > 0 ? (t - at) / duration : 1;
      for (let i = 0; i < PARAMETER_NAMES.length; i += 1) {
        const name = PARAMETER_NAMES[i];
        output[name] = smoothstep(from[name], to[name], progress);
      }
      return true;
    },

    latestSequence(): number {
      return entries.length > 0 ? entries[entries.length - 1].sequence : 0;
    },

    size(): number {
      return entries.length;
    },

    clear(): void {
      entries.length = 0;
      consumedAudio = 0;
      consumedGraphics = 0;
    },
  };
}
