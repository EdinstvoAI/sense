# Временная модель и синхронизация Sense Engine

Архитектура и реализация для [issue №6](https://github.com/EdinstvoAI/Edinstvo-Sense/issues/6). Чистая математика шкалы времени находится в [packages/core/src/timeline.ts](../packages/core/src/timeline.ts), переносимый координатор синхронизации — в [packages/runtime/src/coordinator.ts](../packages/runtime/src/coordinator.ts) и [packages/runtime/src/gate.ts](../packages/runtime/src/gate.ts), ограниченная история переходов — в [packages/runtime/src/transitions.ts](../packages/runtime/src/transitions.ts).

## Единая временная шкала и компенсация задержек

- **Источник времени:** опорная пара ревизии `SessionClock = { revision, anchorFrame, anchorPosition, sampleRate }`. Координата сессии вычисляется напрямую из аудиокадров (`audioFrameToSessionSeconds`), никогда не накапливает `deltaTime` кадров и не зависит от FPS.
- **Графическая презентация (`presentationSessionSeconds`):** вычисляет позицию сессии по `AudioContext.getOutputTimestamp()` (`source: 'output-timestamp'`, где `contextTime` уже отражает физический выход и `outputLatency` не вычитается повторно) либо по fallback `audioContext.currentTime` (`source: 'current-time'` с вычитанием `outputLatencySec = baseLatency + outputLatency`). Экстраполяция ограничена интервалом `[-50 мс, +250 мс]` против скачков после пробуждения вкладки; внутри ревизии гарантируется монотонность (`sessionSec >= lastPosition`).
- **Допустимые пределы рассогласования (`DEFAULT_DRIFT_THRESHOLDS`):**
  - Целевой предел: `targetMaxDriftMs = 16.67 мс` (1 кадр при 60 fps).
  - Критический порог диагностики: `criticalDriftMs = 40 мс`.

## Переносимый координатор синхронизации (`SyncCoordinator`)

Runtime зависит от семантического контракта `SyncCoordinator`, а не от разрядности слова:

| Вариант | Представление | Диапазон номеров на ревизию | Неблокирующий CAS в AudioWorklet | Решение |
| --- | --- | --- | --- | --- |
| 64-битный CAS (`biguint64`) | `SharedArrayBuffer(8)` + `BigUint64Array` + `Atomics.isLockFree(8)` | `2³⁰ − 1` | Да (1 атомарная операция) | Основной режим при поддержке платформой |
| 32-битный CAS (`uint32`) | `SharedArrayBuffer(4)` + `Uint32Array` + `Atomics.isLockFree(4)` | `16 383` (3+1+14+14 бит) | Да (1 атомарная операция без знакового бита) | Автоматический универсальный fallback |
| Без общей памяти (`MessagePort`) | Асинхронные сообщения между потоками | Без жёсткого битового лимита | Нет единой атомарной точки решения при гонке `start`/`stop`/`update` | Не допускается для молчаливой деградации — безопасный отказ `shared-memory-unavailable` до открытия обоих выходов |

### Защита от ABA, переполнения и смена ревизии

- Номера кандидатов монотонно растут (`1..maxSequence`) и никогда не переиспользуются внутри ревизии.
- При попытке превысить `maxSequence` (включая границу `16 383` в 32-битном режиме) координатор возвращает `capacity-exceeded` без переполнения и оборачивания битов.
- Смена ревизии (`pause()` → `resume()` или ротация) создаёт свежую ячейку и сохраняет непрерывность `position`.

## Матрица совместимости хостов

| Среда | `crossOriginIsolated` (COOP+COEP) | `uint32` (`isLockFree(4)`) | `biguint64` (`isLockFree(8)`) | Поведение SDK/Runtime |
| --- | --- | --- | --- | --- |
| Chrome / Chromium (desktop & Android) | Да | Да | Да (64-бит ОС) | `biguint64` (или `uint32` на 32-бит ОС) |
| Safari / WebKit (macOS & iOS) | Да | Да | Требует проверки на целевом устройстве (#11) | `biguint64` при наличии, иначе `uint32` |
| Firefox (desktop) | Да | Да | Да (64-бит ОС) | `biguint64` / `uint32` |
| Хост без COOP/COEP (`crossOriginIsolated === false`) | Нет | Нет | Нет | Безопасный отказ `unsupported-device` (`shared-memory-unavailable`) до выделения ресурсов |

## Ограниченная история переходов (`TransitionHistory`)

- Хранит только **применённые** переходы в пределах лимита `capacity` (по умолчанию `16`); отменённые или просроченные кандидаты в историю не попадают.
- При исчерпании `capacity` новое обновление возвращает `capacity-exceeded` без потери текущей траектории.
- Освобождение памяти происходит автоматически через `acknowledgeConsumed(output, sequence)` (уведомления `parameters-recorded`): удаляются все записи строго старше `min(consumedAudio, consumedGraphics)`, при `stop()`/`dispose()` история очищается целиком.
- `sampleAt(sessionSeconds, buffer)` не выделяет объектов в горячем цикле и позволяет графике после длительного пропуска кадров восстановить точно ту же траекторию, что и аудио.

## Traceability критериев приёмки #6

| Критерий приёмки #6 | Реализация | Тест и команда | Результат |
| --- | --- | --- | --- |
| Временная модель, компенсация задержек, пределы дрейфа | [timeline.ts](../packages/core/src/timeline.ts) | `npm --prefix docs/architecture test` ([time-sync.test.cjs](architecture/time-sync.test.cjs)) | 30 мин (1800 с), переменный FPS, дрейф ≤ 16.67 мс |
| Переносимый координатор (64/32-бит, ABA, `16 383`, fail-closed) | [coordinator.ts](../packages/runtime/src/coordinator.ts), [gate.ts](../packages/runtime/src/gate.ts) | `time-sync.test.cjs`, `lifecycle.test.cjs` | 93/93 тестов, проверены оба режима и отказ без SAB |
| Ограниченная история переходов и гонка `stop`/`update` | [transitions.ts](../packages/runtime/src/transitions.ts), [lifecycle.ts](../packages/runtime/src/lifecycle.ts) | Оба порядка гонки `stop`/`update` на `biguint64` и `uint32`, пропуск кадров, `parameters-recorded` | Все инварианты подтверждены |
| Физические мобильные устройства (30 мин, нагрев, iOS Safari) | Отложено на этап верификации устройств | Физический стенд в #11 | Зафиксировано как открытое ограничение до #11 |
