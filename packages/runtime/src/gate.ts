export const GATE_PHASE = Object.freeze({
  pending: 0n,
  authorized: 1n,
  started: 2n,
  cancelled: 3n,
  interrupted: 4n,
} as const);

export type GatePhase = typeof GATE_PHASE[keyof typeof GATE_PHASE];

export type SessionGateMode = 'biguint64' | 'uint32';

export interface SessionGate {
  readonly buffer: SharedArrayBuffer;
  readonly mode: SessionGateMode;
  readonly maxSequence: number;
}

export interface DecodedGateWord {
  readonly phase: GatePhase;
  readonly candidateAuthorized: boolean;
  readonly candidate: number;
  readonly applied: number;
}

// 64-битная раскладка: 3 бита фазы + 1 бит разрешения кандидата + 30 бит кандидата + 30 бит применённого.
const PHASE_MASK_64 = 7n;
const CANDIDATE_AUTH_BIT_64 = 1n << 3n;
const SEQUENCE_MASK_64 = (1n << 30n) - 1n;
const CANDIDATE_SHIFT_64 = 4n;
const APPLIED_SHIFT_64 = 34n;
export const MAX_SEQUENCE_64 = Number(SEQUENCE_MASK_64);

// 32-битная раскладка (универсальный lock-free fallback без Atomics.isLockFree(8)):
// 3 бита фазы + 1 бит разрешения кандидата + 14 бит кандидата + 14 бит применённого (Uint32Array без знакового бита).
const PHASE_MASK_32 = 7;
const CANDIDATE_AUTH_BIT_32 = 1 << 3;
const SEQUENCE_MASK_32 = (1 << 14) - 1;
const CANDIDATE_SHIFT_32 = 4;
const APPLIED_SHIFT_32 = 18;
export const MAX_SEQUENCE_32 = SEQUENCE_MASK_32;

const view64Cache = new WeakMap<SharedArrayBuffer, BigUint64Array>();
const view32Cache = new WeakMap<SharedArrayBuffer, Uint32Array>();

function isValidPhase(phase: GatePhase): boolean {
  return phase === GATE_PHASE.pending
    || phase === GATE_PHASE.authorized
    || phase === GATE_PHASE.started
    || phase === GATE_PHASE.cancelled
    || phase === GATE_PHASE.interrupted;
}

function assertValidFields(state: DecodedGateWord, maxSequence: number): void {
  if (!isValidPhase(state.phase)) {
    throw new RangeError(`Недопустимая фаза ячейки: ${String(state.phase)}`);
  }
  if (!Number.isSafeInteger(state.candidate) || state.candidate < 0 || state.candidate > maxSequence) {
    throw new RangeError(`Номер кандидата вне диапазона [0, ${maxSequence}]: ${state.candidate}`);
  }
  if (!Number.isSafeInteger(state.applied) || state.applied < 0 || state.applied > maxSequence) {
    throw new RangeError(`Применённый номер вне диапазона [0, ${maxSequence}]: ${state.applied}`);
  }
}

function getView64(buffer: SharedArrayBuffer): BigUint64Array {
  let view = view64Cache.get(buffer);
  if (!view) {
    if (buffer.byteLength < 8) {
      throw new RangeError('Буфер 64-битной ячейки должен иметь размер не менее 8 байт.');
    }
    view = new BigUint64Array(buffer, 0, 1);
    view64Cache.set(buffer, view);
  }
  return view;
}

function getView32(buffer: SharedArrayBuffer): Uint32Array {
  let view = view32Cache.get(buffer);
  if (!view) {
    if (buffer.byteLength < 4) {
      throw new RangeError('Буфер 32-битной ячейки должен иметь размер не менее 4 байт.');
    }
    view = new Uint32Array(buffer, 0, 1);
    view32Cache.set(buffer, view);
  }
  return view;
}

export function isSharedMemory64Supported(): boolean {
  return typeof SharedArrayBuffer === 'function'
    && typeof BigUint64Array === 'function'
    && typeof Atomics === 'object'
    && Atomics !== null
    && typeof Atomics.isLockFree === 'function'
    && Atomics.isLockFree(8);
}

export function isSharedMemory32Supported(): boolean {
  return typeof SharedArrayBuffer === 'function'
    && typeof Uint32Array === 'function'
    && typeof Atomics === 'object'
    && Atomics !== null
    && typeof Atomics.isLockFree === 'function'
    && Atomics.isLockFree(4);
}

export function isSharedMemorySupported(): boolean {
  return isSharedMemory64Supported() || isSharedMemory32Supported();
}

/**
 * Создаёт атомарную ячейку сессии.
 * По умолчанию выбирает 64-битный режим при наличии lock-free 8-байтной атомики
 * и автоматически откатывается на 32-битный lock-free режим (Uint32Array) на платформах без неё.
 */
export function createSessionGate(preferredMode?: SessionGateMode): SessionGate | null {
  const mode: SessionGateMode | null = preferredMode
    ? (preferredMode === 'biguint64'
      ? (isSharedMemory64Supported() ? 'biguint64' : null)
      : (isSharedMemory32Supported() ? 'uint32' : null))
    : (isSharedMemory64Supported() ? 'biguint64' : (isSharedMemory32Supported() ? 'uint32' : null));

  if (!mode) return null;

  try {
    if (mode === 'biguint64') {
      const buffer = new SharedArrayBuffer(8);
      const view = getView64(buffer);
      Atomics.store(view, 0, GATE_PHASE.pending);
      return Object.freeze({ buffer, mode: 'biguint64', maxSequence: MAX_SEQUENCE_64 });
    }
    const buffer = new SharedArrayBuffer(4);
    const view = getView32(buffer);
    Atomics.store(view, 0, Number(GATE_PHASE.pending));
    return Object.freeze({ buffer, mode: 'uint32', maxSequence: MAX_SEQUENCE_32 });
  } catch {
    return null;
  }
}

export function decodeGateWord(word: bigint): DecodedGateWord {
  return Object.freeze({
    phase: (word & PHASE_MASK_64) as GatePhase,
    candidateAuthorized: (word & CANDIDATE_AUTH_BIT_64) !== 0n,
    candidate: Number((word >> CANDIDATE_SHIFT_64) & SEQUENCE_MASK_64),
    applied: Number((word >> APPLIED_SHIFT_64) & SEQUENCE_MASK_64),
  });
}

export function encodeGateWord(state: DecodedGateWord): bigint {
  assertValidFields(state, MAX_SEQUENCE_64);
  return (state.phase & PHASE_MASK_64)
    | (state.candidateAuthorized ? CANDIDATE_AUTH_BIT_64 : 0n)
    | ((BigInt(state.candidate) & SEQUENCE_MASK_64) << CANDIDATE_SHIFT_64)
    | ((BigInt(state.applied) & SEQUENCE_MASK_64) << APPLIED_SHIFT_64);
}

export function decodeGateWord32(word: number): DecodedGateWord {
  const u = word >>> 0;
  return Object.freeze({
    phase: BigInt(u & PHASE_MASK_32) as GatePhase,
    candidateAuthorized: (u & CANDIDATE_AUTH_BIT_32) !== 0,
    candidate: (u >>> CANDIDATE_SHIFT_32) & SEQUENCE_MASK_32,
    applied: (u >>> APPLIED_SHIFT_32) & SEQUENCE_MASK_32,
  });
}

export function encodeGateWord32(state: DecodedGateWord): number {
  assertValidFields(state, MAX_SEQUENCE_32);
  return (((Number(state.phase) & PHASE_MASK_32)
    | (state.candidateAuthorized ? CANDIDATE_AUTH_BIT_32 : 0)
    | ((state.candidate & SEQUENCE_MASK_32) << CANDIDATE_SHIFT_32)
    | ((state.applied & SEQUENCE_MASK_32) << APPLIED_SHIFT_32)) >>> 0);
}

export function readGateState(gate: SessionGate): DecodedGateWord {
  if (gate.mode === 'uint32') {
    return decodeGateWord32(Atomics.load(getView32(gate.buffer), 0));
  }
  return decodeGateWord(Atomics.load(getView64(gate.buffer), 0));
}

function casGate(gate: SessionGate, expected: DecodedGateWord, next: DecodedGateWord): boolean {
  if (gate.mode === 'uint32') {
    const view = getView32(gate.buffer);
    const exp = encodeGateWord32(expected);
    const nxt = encodeGateWord32(next);
    return Atomics.compareExchange(view, 0, exp, nxt) === exp;
  }
  const view = getView64(gate.buffer);
  const exp = encodeGateWord(expected);
  const nxt = encodeGateWord(next);
  return Atomics.compareExchange(view, 0, exp, nxt) === exp;
}

export function tryAuthorizeGate(gate: SessionGate): boolean {
  const current = readGateState(gate);
  if (current.phase !== GATE_PHASE.pending) return false;
  return casGate(gate, current, { ...current, phase: GATE_PHASE.authorized });
}

export function tryStartGate(gate: SessionGate): boolean {
  const current = readGateState(gate);
  if (current.phase !== GATE_PHASE.authorized) return false;
  return casGate(gate, current, { ...current, phase: GATE_PHASE.started });
}

export function tryStageCandidate(gate: SessionGate, sequence: number): boolean {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > gate.maxSequence) return false;
  const current = readGateState(gate);
  if (current.phase !== GATE_PHASE.started || current.candidate !== 0) return false;
  return casGate(gate, current, { ...current, candidate: sequence, candidateAuthorized: false });
}

export function tryAuthorizeCandidate(gate: SessionGate, sequence: number): boolean {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > gate.maxSequence) return false;
  const current = readGateState(gate);
  if (current.phase !== GATE_PHASE.started || current.candidate !== sequence || current.candidateAuthorized) {
    return false;
  }
  return casGate(gate, current, { ...current, candidateAuthorized: true });
}

export function tryApplyCandidate(gate: SessionGate, sequence: number): boolean {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > gate.maxSequence) return false;
  const current = readGateState(gate);
  if (current.phase !== GATE_PHASE.started || current.candidate !== sequence || !current.candidateAuthorized) {
    return false;
  }
  return casGate(gate, current, {
    phase: GATE_PHASE.started,
    candidateAuthorized: false,
    candidate: 0,
    applied: sequence,
  });
}

export function tryCancelCandidate(gate: SessionGate, sequence: number): boolean {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > gate.maxSequence) return false;
  const current = readGateState(gate);
  if (current.candidate !== sequence) return false;
  return casGate(gate, current, { ...current, candidate: 0, candidateAuthorized: false });
}

/**
 * Атомарно закрывает ревизию при остановке, отмене или прерывании.
 * Работает одинаково в 64-битном и 32-битном lock-free режимах:
 * - pending / authorized -> cancelled (вывод не открывался)
 * - started -> interrupted (вывод был открыт и прерывается)
 * - cancelled / interrupted -> остаётся в конечной фазе
 */
export function closeGate(gate: SessionGate): GatePhase {
  for (;;) {
    const current = readGateState(gate);
    if (current.phase === GATE_PHASE.cancelled || current.phase === GATE_PHASE.interrupted) {
      return current.phase;
    }
    const targetPhase = current.phase === GATE_PHASE.started
      ? GATE_PHASE.interrupted
      : GATE_PHASE.cancelled;
    const next: DecodedGateWord = {
      phase: targetPhase,
      candidateAuthorized: false,
      candidate: 0,
      applied: current.applied,
    };
    if (casGate(gate, current, next)) {
      return targetPhase;
    }
  }
}
