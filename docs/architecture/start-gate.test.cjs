const assert = require('node:assert/strict');
const { test } = require('node:test');

const { createSessionWord, phase } = require('./session-word.cjs');

// Model the shared decision without audio devices, browser timing or a renderer.
function startAttempt() {
  const gate = createSessionWord();
  function cancel() {
    for (const [from, to] of [
      [phase.pending, phase.cancelled],
      [phase.authorized, phase.cancelled],
      [phase.started, phase.interrupted],
    ]) {
      const current = gate.read();
      if (current.state === from && gate.change(current, { state: to })) return;
    }
  }
  const canOutput = () => gate.read().state === phase.started;
  return {
    acknowledge(audio, graphics) {
      if (audio !== 'ready' || graphics !== 'ready') {
        cancel();
        return;
      }
      const current = gate.read();
      if (current.state === phase.pending) gate.change(current, { state: phase.authorized });
    },
    firstAudioFrame() {
      const current = gate.read();
      if (current.state === phase.pending && gate.change(current, { state: phase.cancelled })) return false;
      const ready = gate.read();
      return ready.state === phase.authorized && gate.change(ready, { state: phase.started });
    },
    audioBlockAllowed: canOutput,
    graphicsFrameAllowed: canOutput,
    cancel,
  };
}

for (const other of ['late', 'error']) {
  test(`both outputs stay closed when audio is armed and graphics is ${other}`, () => {
    const attempt = startAttempt();
    attempt.acknowledge('ready', other);
    assert.equal(attempt.firstAudioFrame(), false);
    assert.equal(attempt.graphicsFrameAllowed(), false);
  });

  test(`both outputs stay closed when graphics is armed and audio is ${other}`, () => {
    const attempt = startAttempt();
    attempt.acknowledge(other, 'ready');
    assert.equal(attempt.firstAudioFrame(), false);
    assert.equal(attempt.graphicsFrameAllowed(), false);
  });
}

test('enqueuing audio preparation is not a worklet acknowledgement', () => {
  const attempt = startAttempt();
  attempt.acknowledge('enqueued', 'ready');
  assert.equal(attempt.firstAudioFrame(), false);
  assert.equal(attempt.graphicsFrameAllowed(), false);
});

test('authorization cannot reopen an attempt cancelled at its target frame', () => {
  const attempt = startAttempt();
  assert.equal(attempt.firstAudioFrame(), false);
  attempt.acknowledge('ready', 'ready');
  assert.equal(attempt.graphicsFrameAllowed(), false);
});

test('cancellation after both acknowledgements still closes both outputs before start', () => {
  const attempt = startAttempt();
  attempt.acknowledge('ready', 'ready');
  attempt.cancel();
  assert.equal(attempt.firstAudioFrame(), false);
  assert.equal(attempt.audioBlockAllowed(), false);
  assert.equal(attempt.graphicsFrameAllowed(), false);
});

test('graphics observes start only after the worklet decides at the target frame', () => {
  const attempt = startAttempt();
  attempt.acknowledge('ready', 'ready');
  assert.equal(attempt.graphicsFrameAllowed(), false);
  assert.equal(attempt.firstAudioFrame(), true);
  assert.equal(attempt.graphicsFrameAllowed(), true);
});

test('cancellation after start closes both outputs and stale acknowledgements cannot reopen them', () => {
  const attempt = startAttempt();
  attempt.acknowledge('ready', 'ready');
  assert.equal(attempt.firstAudioFrame(), true);
  assert.equal(attempt.audioBlockAllowed(), true);
  assert.equal(attempt.graphicsFrameAllowed(), true);

  attempt.cancel();
  attempt.acknowledge('ready', 'ready');
  assert.equal(attempt.audioBlockAllowed(), false);
  assert.equal(attempt.graphicsFrameAllowed(), false);
});

test('cancelling after the first audio frame prevents the first graphics frame', () => {
  const attempt = startAttempt();
  attempt.acknowledge('ready', 'ready');
  assert.equal(attempt.firstAudioFrame(), true);
  attempt.cancel();
  assert.equal(attempt.audioBlockAllowed(), false);
  assert.equal(attempt.graphicsFrameAllowed(), false);
});
