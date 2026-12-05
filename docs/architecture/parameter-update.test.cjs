const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createSessionWord, phase } = require('./session-word.cjs');

// Модель общего решения об обновлении с управляемыми подтверждениями и номерами кадров.
const deadline = 90;
const targetFrame = 100;
const request = { revision: 1, sequence: 2, targetFrame };

function stageUpdate() {
  const gate = createSessionWord();
  gate.change(gate.read(), { state: phase.started, candidate: request.sequence });
  const acknowledged = new Set();
  function cancel() {
    const current = gate.read();
    if (current.candidate === request.sequence) gate.change(current, { candidate: 0, candidateAuthorized: false });
  }
  function outputAt(frame) {
    const current = gate.read();
    if (current.state !== phase.started) return 'closed';
    return frame >= targetFrame && current.applied === request.sequence ? 'new' : 'previous';
  }
  function apply(expected) {
    return expected.state === phase.started && expected.candidate === request.sequence
      && expected.candidateAuthorized
      && gate.change(expected, { applied: request.sequence, candidate: 0, candidateAuthorized: false });
  }
  function stop(expected) {
    return expected.state === phase.started
      && gate.change(expected, { state: phase.interrupted, candidate: 0, candidateAuthorized: false });
  }
  return {
    acknowledge(output, response, frame = deadline - 1) {
      if (response !== 'error' && (response.revision !== request.revision
        || response.sequence !== request.sequence)) return;
      if (frame >= deadline || response === 'error' || response.targetFrame !== request.targetFrame) {
        cancel();
        return;
      }
      acknowledged.add(output);
      const current = gate.read();
      if (acknowledged.size === 2 && current.state === phase.started && current.candidate === request.sequence) {
        gate.change(current, { candidateAuthorized: true });
      }
    },
    audioAt(frame) {
      if (frame >= targetFrame && (frame !== targetFrame || !apply(gate.read()))) cancel();
      return outputAt(frame);
    },
    graphicsAt: outputAt,
    cancel,
    read: gate.read,
    apply,
    stop,
  };
}

const outputNames = { audio: 'звука', graphics: 'графики' };
for (const [first, second] of [['audio', 'graphics'], ['graphics', 'audio']]) {
  test(`Оба выхода сохраняют прежний переход при отказе ${outputNames[second]} после подтверждения ${outputNames[first]}`, () => {
    const update = stageUpdate();
    update.acknowledge(first, request);
    update.acknowledge(second, 'error');
    assert.equal(update.audioAt(targetFrame), 'previous');
    assert.equal(update.graphicsAt(targetFrame), 'previous');
  });

  test(`Оба выхода сохраняют прежний переход при позднем подтверждении ${outputNames[second]} после готовности ${outputNames[first]}`, () => {
    const update = stageUpdate();
    update.acknowledge(first, request);
    update.acknowledge(second, request, deadline);
    assert.equal(update.audioAt(targetFrame), 'previous');
    assert.equal(update.graphicsAt(targetFrame), 'previous');
  });
}

test('Одного подтверждения недостаточно для обновления, а подтверждение старой ревизии игнорируется', () => {
  const update = stageUpdate();
  update.acknowledge('audio', request);
  update.acknowledge('graphics', { ...request, revision: 0 });
  assert.equal(update.audioAt(targetFrame), 'previous');
  assert.equal(update.graphicsAt(targetFrame), 'previous');
});

test('Оба выхода используют новый переход после его применения в AudioWorklet на целевом кадре', () => {
  const update = stageUpdate();
  update.acknowledge('audio', request);
  update.acknowledge('graphics', request);
  assert.equal(update.audioAt(targetFrame - 1), 'previous');
  assert.equal(update.graphicsAt(targetFrame), 'previous');
  assert.equal(update.audioAt(targetFrame), 'new');
  assert.equal(update.graphicsAt(targetFrame + 1), 'new');
});

test('Отмена разрешённого обновления до целевого кадра сохраняет прежний переход', () => {
  const update = stageUpdate();
  update.acknowledge('audio', request);
  update.acknowledge('graphics', request);
  update.cancel();
  update.acknowledge('graphics', request);
  assert.equal(update.audioAt(targetFrame), 'previous');
  assert.equal(update.graphicsAt(targetFrame), 'previous');
});

test('AudioWorklet отклоняет разрешённый переход после пропуска целевого кадра', () => {
  const update = stageUpdate();
  update.acknowledge('audio', request);
  update.acknowledge('graphics', request);
  assert.equal(update.audioAt(targetFrame + 1), 'previous');
  assert.equal(update.graphicsAt(targetFrame + 1), 'previous');
});


test('Если остановка выигрывает гонку CAS, устаревший переход не применяется', () => {
  const update = stageUpdate();
  update.acknowledge('audio', request);
  update.acknowledge('graphics', request);
  const observed = update.read();
  assert.equal(update.stop(observed), true);
  assert.equal(update.apply(observed), false);
  assert.equal(update.read().applied, 0);
  assert.equal(update.audioAt(targetFrame), 'closed');
  assert.equal(update.graphicsAt(targetFrame), 'closed');
});

test('Если обновление выигрывает гонку CAS, остановка повторяется с новым состоянием ячейки', () => {
  const update = stageUpdate();
  update.acknowledge('audio', request);
  update.acknowledge('graphics', request);
  const observed = update.read();
  assert.equal(update.apply(observed), true);
  assert.equal(update.stop(observed), false);
  assert.equal(update.stop(update.read()), true);
  assert.equal(update.read().applied, request.sequence);
  assert.equal(update.audioAt(targetFrame + 1), 'closed');
  assert.equal(update.graphicsAt(targetFrame + 1), 'closed');
});

test('Подготовка нового перехода сохраняет предыдущий применённый номер у границы диапазона', () => {
  const gate = createSessionWord();
  const lastApplied = (2 ** 30) - 2;
  const candidate = lastApplied + 1;
  assert.equal(gate.change(gate.read(), { state: phase.started, applied: lastApplied }), true);
  assert.equal(gate.change(gate.read(), { candidate, candidateAuthorized: true }), true);
  const current = gate.read();
  assert.equal(current.applied, lastApplied);
  assert.equal(current.candidate, candidate);
  assert.equal(current.candidateAuthorized, true);
  assert.equal(current.state, phase.started);
});
