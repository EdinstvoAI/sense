const assert = require('node:assert/strict');
const { test } = require('node:test');

// Model the shared decision without audio devices, browser timing or a renderer.
const [pending, authorized, started, cancelled] = [0, 1, 2, 3];

function startAttempt() {
  const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const cancel = () => {
    Atomics.compareExchange(gate, 0, pending, cancelled);
    Atomics.compareExchange(gate, 0, authorized, cancelled);
  };
  return {
    acknowledge(audio, graphics) {
      if (audio === 'ready' && graphics === 'ready') {
        Atomics.compareExchange(gate, 0, pending, authorized);
      } else {
        cancel();
      }
    },
    firstAudioFrame() {
      Atomics.compareExchange(gate, 0, pending, cancelled);
      return Atomics.compareExchange(gate, 0, authorized, started) === authorized;
    },
    firstGraphicsFrame: () => Atomics.load(gate, 0) === started,
    cancel,
  };
}

for (const other of ['late', 'error']) {
  test(`both outputs stay closed when audio is armed and graphics is ${other}`, () => {
    const attempt = startAttempt();
    attempt.acknowledge('ready', other);
    assert.equal(attempt.firstAudioFrame(), false);
    assert.equal(attempt.firstGraphicsFrame(), false);
  });

  test(`both outputs stay closed when graphics is armed and audio is ${other}`, () => {
    const attempt = startAttempt();
    attempt.acknowledge(other, 'ready');
    assert.equal(attempt.firstAudioFrame(), false);
    assert.equal(attempt.firstGraphicsFrame(), false);
  });
}

test('enqueuing audio preparation is not a worklet acknowledgement', () => {
  const attempt = startAttempt();
  attempt.acknowledge('enqueued', 'ready');
  assert.equal(attempt.firstAudioFrame(), false);
  assert.equal(attempt.firstGraphicsFrame(), false);
});

test('authorization cannot reopen an attempt cancelled at its target frame', () => {
  const attempt = startAttempt();
  assert.equal(attempt.firstAudioFrame(), false);
  attempt.acknowledge('ready', 'ready');
  assert.equal(attempt.firstGraphicsFrame(), false);
});

test('cancellation after both acknowledgements still closes both outputs before start', () => {
  const attempt = startAttempt();
  attempt.acknowledge('ready', 'ready');
  attempt.cancel();
  assert.equal(attempt.firstAudioFrame(), false);
  assert.equal(attempt.firstGraphicsFrame(), false);
});

test('graphics observes start only after the worklet decides at the target frame', () => {
  const attempt = startAttempt();
  attempt.acknowledge('ready', 'ready');
  assert.equal(attempt.firstGraphicsFrame(), false);
  assert.equal(attempt.firstAudioFrame(), true);
  assert.equal(attempt.firstGraphicsFrame(), true);
});
