const assert = require('node:assert/strict');
const { test } = require('node:test');

const { createSessionWord, phase } = require('./session-word.cjs');

// Модель общего решения о запуске без браузера и устройств вывода.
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

for (const [other, reason] of [['late', 'просрочка'], ['error', 'ошибка']]) {
  test(`Оба выхода закрыты, когда звук готов, а у графики ${reason}`, () => {
    const attempt = startAttempt();
    attempt.acknowledge('ready', other);
    assert.equal(attempt.firstAudioFrame(), false);
    assert.equal(attempt.graphicsFrameAllowed(), false);
  });

  test(`Оба выхода закрыты, когда графика готова, а у звука ${reason}`, () => {
    const attempt = startAttempt();
    attempt.acknowledge(other, 'ready');
    assert.equal(attempt.firstAudioFrame(), false);
    assert.equal(attempt.graphicsFrameAllowed(), false);
  });
}

test('Команда подготовки в очереди не заменяет подтверждение AudioWorklet', () => {
  const attempt = startAttempt();
  attempt.acknowledge('enqueued', 'ready');
  assert.equal(attempt.firstAudioFrame(), false);
  assert.equal(attempt.graphicsFrameAllowed(), false);
});

test('Разрешение не открывает попытку, отменённую на целевом кадре', () => {
  const attempt = startAttempt();
  assert.equal(attempt.firstAudioFrame(), false);
  attempt.acknowledge('ready', 'ready');
  assert.equal(attempt.graphicsFrameAllowed(), false);
});

test('Отмена до запуска закрывает оба выхода даже после двух подтверждений', () => {
  const attempt = startAttempt();
  attempt.acknowledge('ready', 'ready');
  attempt.cancel();
  assert.equal(attempt.firstAudioFrame(), false);
  assert.equal(attempt.audioBlockAllowed(), false);
  assert.equal(attempt.graphicsFrameAllowed(), false);
});

test('Графика начинает вывод только после решения AudioWorklet на целевом кадре', () => {
  const attempt = startAttempt();
  attempt.acknowledge('ready', 'ready');
  assert.equal(attempt.graphicsFrameAllowed(), false);
  assert.equal(attempt.firstAudioFrame(), true);
  assert.equal(attempt.graphicsFrameAllowed(), true);
});

test('Отмена после запуска закрывает оба выхода, а устаревшие подтверждения их не открывают', () => {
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

test('Отмена после первого аудиокадра блокирует первый графический кадр', () => {
  const attempt = startAttempt();
  attempt.acknowledge('ready', 'ready');
  assert.equal(attempt.firstAudioFrame(), true);
  attempt.cancel();
  assert.equal(attempt.audioBlockAllowed(), false);
  assert.equal(attempt.graphicsFrameAllowed(), false);
});
