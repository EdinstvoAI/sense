import type { EngineError, Result } from '../../core/src/index.js';
import {
  MAX_SEQUENCE_32,
  MAX_SEQUENCE_64,
  closeGate,
  createSessionGate,
  isSharedMemory32Supported,
  isSharedMemory64Supported,
  readGateState,
  tryApplyCandidate,
  tryAuthorizeCandidate,
  tryAuthorizeGate,
  tryCancelCandidate,
  tryStageCandidate,
  tryStartGate,
} from './gate.js';
import type { DecodedGateWord, GatePhase, SessionGate, SessionGateMode } from './gate.js';

export interface CoordinatorCapability {
  readonly mode: SessionGateMode | 'unsupported';
  readonly lockFree64: boolean;
  readonly lockFree32: boolean;
  readonly maxSequence: number;
}

/**
 * Переносимый семантический контракт координатора синхронизации.
 * Runtime зависит только от этого интерфейса, а не от разрядности слова (64 или 32 бит).
 */
export interface SyncCoordinator {
  readonly mode: SessionGateMode;
  readonly maxSequence: number;
  readonly gate: SessionGate;
  read(): DecodedGateWord;
  authorize(): boolean;
  start(): boolean;
  stageCandidate(sequence: number): Result<void, EngineError>;
  authorizeCandidate(sequence: number): boolean;
  applyCandidate(sequence: number): boolean;
  cancelCandidate(sequence: number): boolean;
  close(): GatePhase;
}

export function evaluateCoordinatorCapability(): CoordinatorCapability {
  const lockFree64 = isSharedMemory64Supported();
  const lockFree32 = isSharedMemory32Supported();
  if (lockFree64) {
    return Object.freeze({ mode: 'biguint64', lockFree64, lockFree32, maxSequence: MAX_SEQUENCE_64 });
  }
  if (lockFree32) {
    return Object.freeze({ mode: 'uint32', lockFree64, lockFree32, maxSequence: MAX_SEQUENCE_32 });
  }
  return Object.freeze({ mode: 'unsupported', lockFree64: false, lockFree32: false, maxSequence: 0 });
}

export function wrapSessionGate(gate: SessionGate): SyncCoordinator {
  return Object.freeze({
    mode: gate.mode,
    maxSequence: gate.maxSequence,
    gate,
    read: () => readGateState(gate),
    authorize: () => tryAuthorizeGate(gate),
    start: () => tryStartGate(gate),
    stageCandidate(sequence: number): Result<void, EngineError> {
      if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > gate.maxSequence) {
        return { ok: false, error: { code: 'capacity-exceeded' } };
      }
      if (!tryStageCandidate(gate, sequence)) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      return { ok: true, value: undefined };
    },
    authorizeCandidate: (sequence: number) => tryAuthorizeCandidate(gate, sequence),
    applyCandidate: (sequence: number) => tryApplyCandidate(gate, sequence),
    cancelCandidate: (sequence: number) => tryCancelCandidate(gate, sequence),
    close: () => closeGate(gate),
  });
}

/**
 * Создаёт координатор синхронизации. При отсутствии lock-free общей памяти возвращает null
 * (безопасный отказ обоих выходов без открытия вывода).
 */
export function createSyncCoordinator(preferredMode?: SessionGateMode): SyncCoordinator | null {
  const gate = createSessionGate(preferredMode);
  if (!gate) return null;
  return wrapSessionGate(gate);
}
