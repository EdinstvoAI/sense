# Жизненный цикл движка Sense Engine

Архитектура и реализация для [issue №5](https://github.com/EdinstvoAI/Edinstvo-Sense/issues/5). Таблица состояний и допустимых команд описана в [packages/core/src/lifecycle.ts](../packages/core/src/lifecycle.ts), реализация оркестратора Runtime — в [packages/runtime/src/lifecycle.ts](../packages/runtime/src/lifecycle.ts), атомарная ячейка запуска и остановки — в [packages/runtime/src/gate.ts](../packages/runtime/src/gate.ts), шина событий — в [packages/runtime/src/events.ts](../packages/runtime/src/events.ts).

## Конечный автомат состояний

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> preparing: prepare(scene)
  preparing --> ready: оба адаптера готовы
  preparing --> stopping: stop()
  preparing --> failed: отказ / таймаут
  ready --> running: start()
  ready --> stopping: stop()
  running --> paused: pause()
  running --> interrupted: сбой / прерывание хоста
  running --> stopping: stop()
  paused --> running: resume()
  paused --> interrupted: прерывание хоста
  paused --> stopping: stop()
  interrupted --> running: resume()
  interrupted --> stopping: stop()
  stopping --> stopped: ресурсы освобождены
  stopping --> failed: operation-timeout(stop)
  stopped --> preparing: prepare() / prepare(scene)
  failed --> preparing: prepare(scene)
  failed --> stopping: stop()
  idle --> disposed: dispose()
  preparing --> disposed: dispose()
  ready --> disposed: dispose()
  running --> disposed: dispose()
  paused --> disposed: dispose()
  interrupted --> disposed: dispose()
  stopping --> disposed: dispose()
  stopped --> disposed: dispose()
  failed --> disposed: dispose()
  disposed --> [*]
```

## Допустимые операции по состояниям

Недопустимая операция для текущего состояния (или повторный конкурентный вызов `prepare` / `start`) возвращает `{ ok: false, error: { code: 'invalid-state' } }` без изменения состояния.

| Состояние | Допустимые команды | Поведение и инварианты |
| --- | --- | --- |
| `idle` | `prepare`, `dispose` | Ресурсы выходов не выделены, `scene === null`, `position === 0`. |
| `preparing` | `stop`, `dispose` | Идёт подготовка обоих адаптеров. Повторный `prepare` возвращает `invalid-state`. `stop`/`dispose` отменяют подготовку вне очереди. |
| `ready` | `start`, `stop`, `dispose`, `updateParameters` | Оба выхода подготовлены и закрыты. `updateParameters` сохраняет проверенные параметры без открытия вывода. |
| `running` | `pause`, `stop`, `dispose`, `updateParameters` | Оба выхода открыты на общей ревизии часов (`SessionGate === started`). |
| `paused` | `resume`, `stop`, `dispose`, `updateParameters` | Вывод закрыт (`audio.silence()`), позиция сессии `position` сохранена. |
| `interrupted` | `resume`, `stop`, `dispose` | Системное прерывание (`graphics`, `audio`, `host` / iOS Safari). Оба выхода закрыты (`gate === interrupted`), `position` сохранена для `resume` или завершения через `stop`. |
| `stopping` | `dispose` | Идёт освобождение ресурсов обоих выходов в пределах бюджета `stopMs`. |
| `stopped` | `prepare`, `dispose` | Ресурсы сессии освобождены, `position === 0`, проверенная `scene` сохранена для повторного `prepare()`. |
| `failed` | `prepare`, `stop`, `dispose` | Возникает при невосстановимой ошибке, отказе подготовки или таймауте `stop`. Старые дескрипторы изолированы. |
| `disposed` | `dispose` (идемпотентно) | Конечное состояние. Все ресурсы и подписки освобождены. Повторный `dispose()` возвращает `ok` без повторного освобождения. |

## Владение ресурсами, отмена и дедлайны

- **Проверка общей памяти до выделения ресурсов:** перед вызовом `prepare` у адаптеров Runtime проверяет доступность lock-free общей памяти (`createSessionGate()`): при наличии `BigUint64Array` + `Atomics.isLockFree(8)` выбирается 64-битный режим (`biguint64`, до `2³⁰ − 1` обновлений на ревизию), иначе автоматически используется универсальный 32-битный lock-free режим (`uint32` на `Int32Array` + `Atomics.isLockFree(4)`, до `16 383` обновлений на ревизию с теми же атомарными гарантиями CAS). Если недоступна даже 32-битная общая память, возвращается `unsupported-device` (`reason: 'shared-memory-unavailable'`), оба выхода остаются нетронутыми.
- **Прямой путь отмены вне очереди (`stop` и `dispose`):** до первого `await` Runtime увеличивает счётчик `generation`, атомарно закрывает `SessionGate` через `Atomics.compareExchange` (`pending`/`authorized → cancelled`, `started → interrupted`), вызывает `audio.silence()`, запускает сигнал `PreparationCancellation.abort()` и переводит незавершённые операции в `cancelled`.
- **Позднее завершение зависших операций:** если зависший `prepare` завершается успехом после отмены или таймаута, Runtime освобождает этот ресурс ровно один раз (учёт через `WeakSet` освобождённых выходов) и не публикует его в новом поколении. Поздний `reject` перехватывается без `unhandledRejection`.
- **Дедлайны (по умолчанию, настраиваются через `RuntimeTimeouts`):**
  - `prepare`: `5000 мс` → `operation-timeout` (`operation: 'prepare'`)
  - `start` / `resume`: `3000 мс` → `startup-timeout`
  - `updateParameters`: `2000 мс` → `update-timeout`
  - `pause`: `2000 мс` → `operation-timeout` (`operation: 'pause'`)
  - `stop`: `2000 мс` → `operation-timeout` (`operation: 'stop'`), переход в `failed`
  - `dispose`: `2000 мс` → `operation-timeout` (`operation: 'dispose'`), окончательное состояние `disposed`
- **Повторный `dispose()`:** конкурентный вызов присоединяется к уже запущенному `disposePromise`, исключая двойное освобождение.

## Гонка `start`/`stop` и системные прерывания (iOS / Safari)

- При `start`/`resume` Runtime активирует аудио (внутри пользовательского жеста), вычисляет `firstAudioFrame = anchorFrame + leadFrames`, параллельно вызывает `arm` обоих адаптеров, сверяет `scope` и `firstAudioFrame` в обоих ACK и атомарно переводит `SessionGate` в `authorized`.
- Если `stop` успевает раньше AudioWorklet: `authorized → cancelled` — оба выхода остаются закрытыми, а поздняя попытка `tryStartGate` возвращает `false` (отменённая ревизия не может открыться).
- Если AudioWorklet успел `authorized → started`, а затем пришёл `stop`: `closeGate` переводит `started → interrupted`, вызывается `audio.silence()` и освобождаются оба адаптера.
- При потере WebGL-контекста, системной приостановке аудио или сворачивании/блокировке экрана (`handleHostInterruption('host')`) активная сессия переводится в `interrupted`, `position` сохраняется, а политика автоматического или ручного `resume` остаётся во внешнем приложении.

## События, изоляция ошибок и повторный вход

- Шина событий (`packages/runtime/src/events.ts`) гарантирует строгий FIFO-порядок (`state`, `error`, `interruption`, `quality`).
- Исключение в одном подписчике изолируется (`try/catch`) и не нарушает доставку остальным подписчикам и состояние Runtime.
- Повторный вход из callback (`stop()`, `subscribe()`, `unsubscribe()`, `snapshot()`) безопасен: новые события встают в хвост очереди, отписка действует немедленно, новая подписка не получает уже доставляемое событие.
- Бесконечная рекурсия событий ограничена `DEFAULT_MAX_EVENT_CHAIN_DEPTH = 32` (настраивается через `maxEventChainDepth`).

## Traceability критериев приёмки #5

| Критерий приёмки #5 | Реализация | Тест и команда | Результат |
| --- | --- | --- | --- |
| Состояния и переходы, ошибки и восстановление | [lifecycle.ts (core)](../packages/core/src/lifecycle.ts), [lifecycle.ts (runtime)](../packages/runtime/src/lifecycle.ts) | `npm --prefix docs/architecture test` ([lifecycle.test.cjs](architecture/lifecycle.test.cjs)) | 86/86 тестов пройдены |
| Типизированные контракты и допустимые/недопустимые операции | `ALLOWED_COMMANDS_BY_STATE`, `ALLOWED_STATE_TRANSITIONS`, [types.ts](../packages/runtime/src/types.ts) | AST-проверка `check.cjs`, строгая нейтральная компиляция ES2022 (`tsconfig.semantic.json`, `tsconfig.neutral.json`) | Без DOM/Node, без нарушений графа |
| Владение и освобождение ресурсов, зависшие операции, дедлайны | `disposeOnce`, `releaseOutputs`, `raceWithBudget`, идемпотентный `dispose` | Тесты `FakeClock`, зависшего `prepare`, таймаутов `stop`/`dispose`, `shared-memory-unavailable` | Поздний ресурс освобождается 1 раз, утечек нет |
| Гонка `start`/`stop`, системные прерывания, реентрантность событий | [gate.ts](../packages/runtime/src/gate.ts), [events.ts](../packages/runtime/src/events.ts), `handleHostInterruption` | Тесты обоих порядков гонки `start`/`stop`, устаревших уведомлений, исключений и рекурсии в `lifecycle.test.cjs` | Все инварианты подтверждены |
