# Публичный SDK, безопасность входа и внешние bindings

Документ фиксирует контракт публичного SDK `packages/sdk`, границы модели угроз (Security by Design), политику cross-realm объектов, защиту от перегрузки, косвенную диагностику нагрузки и эксплуатационные рекомендации (Issue #7, [ADR-0006](DECISIONS.md#adr-0006--публичный-sdk-security-by-design-и-граница-внешних-bindings)).

## 1. Контракт публичного SDK (`packages/sdk`)

Публичный SDK предоставляет единую типизированную точку входа `createPublicEngine(options)` без зависимостей от UI-фреймворков (`studio`), DOM и продуктовой логики конкретных потребителей (включая «Истину»).

- **Жизненный цикл:** `prepare(input?)`, `start()`, `pause()`, `resume()`, `stop()`, `dispose()`, `handleHostInterruption(source?)`.
- **Обновление состояния:** `updateParameters(input)` с синхронной нормализацией и валидацией до первого `await`.
- **Наблюдаемость:** `snapshot()`, `subscribe(listener)`, `diagnostics()`, `reportFrameMetric(frameMs, dropped?)`, `reportAudioMetric(overBudget)`.
- **Технические опции хоста:** `quality` (`'adaptive' | 'low' | 'high'`), `volume` (`[0, 1]`), `maxInstances`, `minPrepareIntervalMs`, `maxEventChainDepth`, `timeouts`, `diagnostics`. Они строго отделены от семантического контекста (`packages/parameters`).

## 2. Внешние bindings и запрещённые поверхности

- **Разрешённая поверхность интеграции:** декларативные данные (`SceneV1`, `SemanticParameters`), выбор зарегистрированного профиля из `ProfileRegistry` и технические опции хоста.
- **Запрещённые поверхности:** передача произвольного JS-кода, динамическая компиляция шейдеров (GLSL/WGSL) из внешнего ввода, пользовательские `Function`/выражения, произвольные ссылки на внутренние модули движка (контролируется AST-проверкой графа импортов `docs/architecture/check.cjs`).
- **Нативные / WASM / iframe-bindings:** внешние обёртки должны передавать данные строго через публичный контракт `packages/sdk`. Если в будущих внешних протоколах, обмене ключами, подписи пресетов или хранении появится криптография, применяется политика постквантовой криптографии по [ADR-0003](DECISIONS.md#adr-0003--политика-постквантовой-криптографии) (стандарты NIST PQC: ML-KEM / ML-DSA / SLH-DSA или гибридные PQC-схемы).

## 3. Security by Design и граница модели угроз

### 3.1. Что защищает `packages/sdk`

1. **Два класса лимитов — жёсткие лимиты безопасности (статические) и операционные лимиты (динамические):**
   - **Статические (`SDK_LIMITS`, никогда не ослабляются):**
     - `maxInstances = 4` — глобальный потолок одновременных экземпляров движка (опция `maxInstances` может только ужесточать предел); `dispose()` идемпотентно освобождает ровно один слот.
     - `maxRecordKeys = 32` — ограничение числа ключей объекта с ранним выходом в `for..in` + `Object.hasOwn`.
     - `maxInputDepth = 4` — ограничение глубины вложенности.
     - `maxTotalNodes = 128` — общий бюджет посещаемых узлов по всему дереву объекта (защита от экспоненциального раздувания $32^3$).
     - `maxStringLength = 128` — ограничение длины строковых значений.
     - `minPrepareIntervalMs = 50` — базовый минимальный интервал между вызовами `prepare()`.
   - **Динамические (`LoadAssessment.effectiveLimits`, подстраиваются под текущую нагрузку):**
     - `nominal`: `minPrepareIntervalMs = base × 1`, `minUpdateIntervalMs = 0 мс`, масштаб бюджетов `operationTimeoutScale = 1.0`, атомарный шаг `updateMs = 500 мс` + до 1 продления `+500 мс` (итого до `1000 мс`).
     - `degraded`: `minPrepareIntervalMs = base × 2`, `minUpdateIntervalMs = 50 мс`, `operationTimeoutScale = 1.5`, атомарный шаг `500 мс` + до 1 продления `+500 мс`.
     - `overloaded`: `minPrepareIntervalMs = base × 4`, `minUpdateIntervalMs = 120 мс`, `operationTimeoutScale = 2.0`, атомарный шаг `500 мс` + до 2 продлений `+500 мс` (итого до `1500 мс`).
     - При раннем завершении атомарной операции таймер и ячейка `SessionGate` / `SyncCoordinator` освобождаются немедленно. Если за `500 мс` операция ещё не завершена, вместо немедленной отмены вхолостую выдаётся ограниченное продление `+500 мс`. Бюджеты `stopMs` и `disposeMs` остаются фиксированными без продлений.
2. **Единый источник истины по состояниям:**
   - Публичный SDK не дублирует конечный автомат: допустимость команд проверяется через `canRunCommandInState` из `packages/core`, а внутренняя подписка на `runtime.subscribe` реактивно отменяет отложенные `updateParameters` и таймеры троттлинга при любом несовместимом переходе (включая аппаратные прерывания из WebGL/AudioWorklet).
2. **Защита от Prototype Pollution и скрытых побочных эффектов:**
   - Явный запрет ключей `__proto__`, `constructor`, `prototype`; запись нормализованных полей выполняется только через `Object.defineProperty` на чистом объекте.
   - Отклонение аксессоров (`get`/`set`), неперечисляемых собственных свойств, символьных ключей, циклических ссылок, массивов, `Date`, экземпляров классов и пользовательских `Symbol.toStringTag` без их вызова.
3. **Копирование входа до первого `await` и неизменяемые снимки:**
   - `prepare(input)` и `updateParameters(input)` синхронно нормализуют и замораживают (`Object.freeze`) входные данные до первого `await`. Последующие мутации исходных объектов хостом не влияют на движок.
   - `snapshot()` и события `subscribe()` отдают замороженные снимки; исключения пользовательских подписчиков изолируются, а реентрантные вызовы (например, `engine.stop()` из `subscribe()`) обрабатываются безопасно с лимитом глубины цепочки событий.
4. **Coalescing и Rate-Limiting:**
   - Конкурентные вызовы `updateParameters` объединяются (coalescing): при активном обновлении промежуточный ожидающий запрос отменяется (`cancelled`), а после завершения текущего применяется последний актуальный.
   - Повторные вызовы `prepare` чаще `minPrepareIntervalMs` отклоняются с `capacity-exceeded`.

### 3.2. Поддержка cross-realm объектов (`iframe` / `vm`)

`isPlainRecord(value, allowCrossRealm = true)` принимает обычные объекты из других JS realms (например, переданные из `iframe` или `vm.runInNewContext`), если:
- `Object.getPrototypeOf(proto) === null` (стандартный `Object.prototype` чужого realm),
- ни на самом объекте, ни на его прототипе нет собственного `Symbol.toStringTag` (чтобы `Object.prototype.toString.call(value)` не мог запустить getter),
- `Object.prototype.toString.call(value) === '[object Object]'`.

Все остальные проверки (только собственные перечисляемые data-свойства, отсутствие аксессоров/символов/циклов/опасных ключей) сохраняются в полном объёме.

### 3.3. Граница модели угроз (Threat Model Boundary)

`packages/sdk` — это библиотека в адресном пространстве хоста, а **не песочница (sandbox) против враждебного кода в том же JS realm**. В частности, если злонамеренный код уже исполняется в том же JS realm и передаёт `Proxy` с ловушками (`getPrototypeOf`, `ownKeys`, `getOwnPropertyDescriptor`) или объект с миллионами неперечисляемых свойств, библиотека минимизирует ущерб (отлавливает исключения ловушек и возвращает `unreadable-record`), но полная изоляция недоверенного JS-кода требует системного разделения процессов/iframe/CSP на стороне хоста.

## 4. Косвенная диагностика нагрузки (`LoadDiagnostics`)

- `createLoadDiagnostics()` отслеживает скользящее окно длительности кадров (`frameMs`), пропуски кадров (`dropped`) и перегрузки аудиоблоков (`overBudget`).
- Переключение рекомендации качества `suggestedQuality` (`'high'` ↔ `'low'`) защищено **гистерезисом** (`degradeAfterFrames`, `recoverAfterFrames`), исключающим дребезг при одиночных всплесках.
- Поле `thermalInference` всегда равно `'unsupported'`: падение FPS или рост времени кадра **не интерпретируются как доказательство перегрева устройства** (браузер не предоставляет достоверного термального API, а причинами могут быть фоновые задачи, энергосбережение или конкурирующие вкладки).

## 5. Эксплуатационные рекомендации

- **Рекомендуемая длительность сессии:** 20–30 минут.
- **Целевой ориентир непрерывной работы:** 30 минут (1800 с) без накопления дрейфа времени (подтверждено в #6, `docs/TIME-SYNC.md`).
- **Ограничения длительных сессий и нагрева:** при длительной непрерывной генерации (свыше 30 минут) на мобильных устройствах возможен нагрев и системное снижение частот ОС; хосту рекомендуется ориентироваться на `diagnostics().suggestedQuality`, корректно обрабатывать `handleHostInterruption()` при сворачивании вкладки и не обещать пользователю аппаратную диагностику температуры.

## 6. Traceability критериев приёмки (Issue #7)

| Критерий приёмки | Реализация | Независимый тест | Команда проверки | Фактический результат | Артефакт |
|---|---|---|---|---|---|
| Единый типизированный SDK без UI и продуктовой логики | `packages/sdk/src/sdk.ts`, `packages/sdk/src/index.ts`, `docs/architecture/check.cjs` | `docs/architecture/architecture.test.cjs` + `sdk.test.cjs` | `npm --prefix docs/architecture test` | 100/100 тестов пройдены, граф импортов чист | `packages/sdk/src/index.ts` |
| Валидация тех. настроек, лимит экземпляров и идемпотентный `dispose` | `packages/sdk/src/sdk.ts` (`validateTechnicalOptions`, `activeInstancesCount`) | `sdk.test.cjs`: валидация `volume`/`quality`/`maxInstances`/`minPrepareIntervalMs`/getters + слоты | `npm --prefix docs/architecture test` | PASS (все негативные входы отклонены, getter не вызван) | `packages/sdk/src/sdk.ts` |
| Cross-realm объекты, лимиты, запрет циклов, аксессоров, `__proto__` и `Symbol.toStringTag` | `packages/sdk/src/limits.ts` (`isPlainRecord`, `normalizeUntrustedRecord`) | `sdk.test.cjs`: `vm.runInNewContext`, 500 ключей, цикл, getter, `Date`, `__proto__`, `Symbol`, `Symbol.toStringTag` | `npm --prefix docs/architecture test` | PASS | `packages/sdk/src/limits.ts` |
| Копирование входа до первого `await`, неизменяемость `snapshot()`/`subscribe()`, coalescing, rate-limit `prepare` | `packages/sdk/src/sdk.ts` | `sdk.test.cjs`: мутация после вызова, `Object.isFrozen`, coalescing 3 вызовов, rate-limit | `npm --prefix docs/architecture test` | PASS | `packages/sdk/src/sdk.ts` |
| Изоляция ошибок подписчика и безопасная реентрантность через `PublicEngine` | `packages/sdk/src/sdk.ts` + `packages/runtime/src/events.ts` | `sdk.test.cjs`: исключение в 1-м подписчике, `engine.stop()` из 2-го подписчика | `npm --prefix docs/architecture test` | PASS | `docs/architecture/sdk.test.cjs` |
| Косвенная диагностика нагрузки с гистерезисом и `thermalInference: 'unsupported'` | `packages/sdk/src/diagnostics.ts` | `sdk.test.cjs`: деградация, гистерезис восстановления, аудио-перегрузки | `npm --prefix docs/architecture test` | PASS | `packages/sdk/src/diagnostics.ts` |
| Граница угроз, внешние bindings и эксплуатационные рекомендации (20–30 мин) | `docs/SDK.md`, `docs/DECISIONS.md` (ADR-0006) | Ревью документации и ссылок | `npm --prefix docs/architecture test` | Актуально | `docs/SDK.md`, `docs/DECISIONS.md` |
