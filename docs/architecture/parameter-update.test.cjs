const assert = require('node:assert/strict');
const { test } = require('node:test');

// Model the shared update decision using fake acknowledgements and frame numbers.
const [pending, authorized, applied, cancelled] = [0, 1, 2, 3];
const deadline = 90;
const targetFrame = 100;
const request = { revision: 1, sequence: 2, targetFrame };

function stageUpdate() {
  const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const acknowledged = new Set();
  function cancel() {
    Atomics.compareExchange(gate, 0, pending, cancelled);
    Atomics.compareExchange(gate, 0, authorized, cancelled);
  }
  return {
    acknowledge(output, response, frame = deadline - 1) {
      if (response !== 'error' && (response.revision !== request.revision
        || response.sequence !== request.sequence)) return;
      if (frame >= deadline || response === 'error') {
        cancel();
        return;
      }
      if (response.targetFrame !== request.targetFrame) {
        cancel();
        return;
      }
      acknowledged.add(output);
      if (acknowledged.size === 2) Atomics.compareExchange(gate, 0, pending, authorized);
    },
    audioAt(frame) {
      if (frame === targetFrame) {
        Atomics.compareExchange(gate, 0, pending, cancelled);
        Atomics.compareExchange(gate, 0, authorized, applied);
      } else if (frame > targetFrame) {
        cancel();
      }
      return frame >= targetFrame && Atomics.load(gate, 0) === applied ? 'new' : 'previous';
    },
    graphicsAt(frame) {
      return frame >= targetFrame && Atomics.load(gate, 0) === applied ? 'new' : 'previous';
    },
    cancel,
  };
}

for (const [first, second] of [['audio', 'graphics'], ['graphics', 'audio']]) {
  test(`both outputs retain the previous transition when ${second} rejects after ${first} ACKs`, () => {
    const update = stageUpdate();
    update.acknowledge(first, request);
    update.acknowledge(second, 'error');
    assert.equal(update.audioAt(targetFrame), 'previous');
    assert.equal(update.graphicsAt(targetFrame), 'previous');
  });

  test(`a late ${second} ACK after ${first} is ready cannot change either transition`, () => {
    const update = stageUpdate();
    update.acknowledge(first, request);
    update.acknowledge(second, request, deadline);
    assert.equal(update.audioAt(targetFrame), 'previous');
    assert.equal(update.graphicsAt(targetFrame), 'previous');
  });
}

test('one early ACK cannot apply an update and an old revision does not count', () => {
  const update = stageUpdate();
  update.acknowledge('audio', request);
  update.acknowledge('graphics', { ...request, revision: 0 });
  assert.equal(update.audioAt(targetFrame), 'previous');
  assert.equal(update.graphicsAt(targetFrame), 'previous');
});

test('both outputs use the new transition only after the worklet applies it at the target', () => {
  const update = stageUpdate();
  update.acknowledge('audio', request);
  update.acknowledge('graphics', request);
  assert.equal(update.audioAt(targetFrame - 1), 'previous');
  assert.equal(update.graphicsAt(targetFrame), 'previous');
  assert.equal(update.audioAt(targetFrame), 'new');
  assert.equal(update.graphicsAt(targetFrame + 1), 'new');
});

test('cancelling an authorized update before the target keeps the previous transition', () => {
  const update = stageUpdate();
  update.acknowledge('audio', request);
  update.acknowledge('graphics', request);
  update.cancel();
  update.acknowledge('graphics', request);
  assert.equal(update.audioAt(targetFrame), 'previous');
  assert.equal(update.graphicsAt(targetFrame), 'previous');
});

test('the worklet does not apply an authorized transition after missing its target', () => {
  const update = stageUpdate();
  update.acknowledge('audio', request);
  update.acknowledge('graphics', request);
  assert.equal(update.audioAt(targetFrame + 1), 'previous');
  assert.equal(update.graphicsAt(targetFrame + 1), 'previous');
});
