// Architecture model. All competing transitions CAS the same word for a session revision.
const phase = Object.freeze({ pending: 0, authorized: 1, started: 2, cancelled: 3, interrupted: 4 });
const sequenceMask = (1n << 30n) - 1n;

function encode({ state, candidateAuthorized, candidate, applied }) {
  return BigInt(state) | (candidateAuthorized ? 8n : 0n) | (BigInt(candidate) << 4n) | (BigInt(applied) << 34n);
}

function createSessionWord() {
  const cell = new BigUint64Array(new SharedArrayBuffer(BigUint64Array.BYTES_PER_ELEMENT));
  return {
    read() {
      const word = Atomics.load(cell, 0);
      return {
        word,
        state: Number(word & 7n),
        candidateAuthorized: (word & 8n) !== 0n,
        candidate: Number((word >> 4n) & sequenceMask),
        applied: Number(word >> 34n),
      };
    },
    change(expected, fields) {
      const replacement = encode({ ...expected, ...fields });
      return Atomics.compareExchange(cell, 0, expected.word, replacement) === expected.word;
    },
  };
}

module.exports = { createSessionWord, phase };
