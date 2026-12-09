export const GATE_PHASE = Object.freeze({
  pending: 0n,
  authorized: 1n,
  started: 2n,
  cancelled: 3n,
  interrupted: 4n,
} as const);

export type GatePhase = typeof GATE_PHASE[keyof typeof GATE_PHASE];

export interface SessionGate {
  readonly buffer: SharedArrayBuffer;
}

export interface DecodedGateWord {
  readonly phase: GatePhase;
  readonly candidateAuthorized: boolean;
  readonly candidate: number;
  readonly applied: number;
}

const PHASE_MASK = 7n;
const CANDIDATE_AUTH_BIT = 1n << 3n;
const SEQUENCE_MASK = (1n << 30n) - 1n;
const CANDIDATE_SHIFT = 4n;
const APPLIED_SHIFT = 34n;

export function isSharedMemorySupported(): boolean {
  return typeof SharedArrayBuffer === 'function'
    && typeof BigUint64Array === 'function'
    && typeof Atomics === 'object'
    && Atomics !== null
    && typeof Atomics.isLockFree === 'function'
    && Atomics.isLockFree(8);
}

export function createSessionGate(): SessionGate | null {
  if (!isSharedMemorySupported()) return null;
  try {
    const buffer = new SharedArrayBuffer(8);
    const view = new BigUint64Array(buffer);
    Atomics.store(view, 0, GATE_PHASE.pending);
    return Object.freeze({ buffer });
  } catch {
    return null;
  }
}

export function decodeGateWord(word: bigint): DecodedGateWord {
  return Object.freeze({
    phase: (word & PHASE_MASK) as GatePhase,
    candidateAuthorized: (word & CANDIDATE_AUTH_BIT) !== 0n,
    candidate: Number((word >> CANDIDATE_SHIFT) & SEQUENCE_MASK),
    applied: Number((word >> APPLIED_SHIFT) & SEQUENCE_MASK),
  });
}

export function encodeGateWord(state: DecodedGateWord): bigint {
  return (state.phase & PHASE_MASK)
    | (state.candidateAuthorized ? CANDIDATE_AUTH_BIT : 0n)
    | ((BigInt(state.candidate) & SEQUENCE_MASK) << CANDIDATE_SHIFT)
    | ((BigInt(state.applied) & SEQUENCE_MASK) << APPLIED_SHIFT);
}

export function readGateState(gate: SessionGate): DecodedGateWord {
  const view = new BigUint64Array(gate.buffer);
  return decodeGateWord(Atomics.load(view, 0));
}

export function compareExchangeGate(gate: SessionGate, expected: bigint, next: bigint): boolean {
  const view = new BigUint64Array(gate.buffer);
  return Atomics.compareExchange(view, 0, expected, next) === expected;
}

export function tryAuthorizeGate(gate: SessionGate): boolean {
  const view = new BigUint64Array(gate.buffer);
  const current = Atomics.load(view, 0);
  const decoded = decodeGateWord(current);
  if (decoded.phase !== GATE_PHASE.pending) return false;
  const next = encodeGateWord({ ...decoded, phase: GATE_PHASE.authorized });
  return Atomics.compareExchange(view, 0, current, next) === current;
}

export function tryStartGate(gate: SessionGate): boolean {
  const view = new BigUint64Array(gate.buffer);
  const current = Atomics.load(view, 0);
  const decoded = decodeGateWord(current);
  if (decoded.phase !== GATE_PHASE.authorized) return false;
  const next = encodeGateWord({ ...decoded, phase: GATE_PHASE.started });
  return Atomics.compareExchange(view, 0, current, next) === current;
}

/**
 * Атомарно закрывает ревизию при остановке, отмене или прерывании.
 * - pending / authorized -> cancelled (вывод не открывался)
 * - started -> interrupted (вывод был открыт и прерывается)
 * - cancelled / interrupted -> остаётся в конечной фазе
 * Возвращает итоговую закрытую фазу.
 */
export function closeGate(gate: SessionGate): GatePhase {
  const view = new BigUint64Array(gate.buffer);
  for (;;) {
    const current = Atomics.load(view, 0);
    const decoded = decodeGateWord(current);
    if (decoded.phase === GATE_PHASE.cancelled || decoded.phase === GATE_PHASE.interrupted) {
      return decoded.phase;
    }
    const targetPhase = decoded.phase === GATE_PHASE.started
      ? GATE_PHASE.interrupted
      : GATE_PHASE.cancelled;
    const next = encodeGateWord({
      phase: targetPhase,
      candidateAuthorized: false,
      candidate: 0,
      applied: decoded.applied,
    });
    if (Atomics.compareExchange(view, 0, current, next) === current) {
      return targetPhase;
    }
  }
}
