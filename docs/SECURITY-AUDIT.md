# Комплексный аудит безопасности Edinstvo Sense (Issue #13)

Документ фиксирует модель угроз, матрицу атак и защит, результаты статического, динамического и fuzz-аудита всех подсистем (`core`, `parameters`, `scenes`, `profiles`, `runtime`, `graphics`, `audio`, `sdk`), а также отчёт об остаточных рисках.

## 1. Модель угроз (Client-Side Audiovisual Threat Model)

Edinstvo Sense исполняется полностью на стороне клиента (в браузере) без серверной части и без хранения ПДн. Основные активы и поверхности атаки:
1. **Публичная граница SDK и импорт сцен (`packages/sdk`, `packages/scenes`):** недоверенные JSON/JS-объекты от хост-приложений или пользовательского импорта.
2. **GPU и шейдерный конвейер (`packages/graphics`):** компиляция GLSL, управление ресурсами WebGL2, потеря контекста, визуальный комфорт.
3. **Аудиопоток и слуховая безопасность (`packages/audio`):** `AudioWorklet`, защита от клиппинга, DC-смещения, `NaN`-взрыва, резких скачков громкости.
4. **Конкурентность и жизненный цикл (`packages/runtime`, `packages/core`):** гонки команд (`start`/`stop`/`update`), зависшие промисы, утечки состояния.
5. **Цепочка поставок и криптография (`package.json`, CI, ADR-0003):** компрометация зависимостей, публикация в npm, запрет классической не-PQC криптографии.

## 2. Матрица атак и реализованных защит

| Категория угрозы | Сценарий атаки / дефекта | Реализованная защита | Проверка в CI |
| --- | --- | --- | --- |
| Prototype Pollution / Cross-realm | `__proto__`, `constructor.prototype`, `Proxy`, геттеры с побочными эффектами | `readOwnFields`, `normalizeUntrustedRecord`, `FORBIDDEN_KEYS`, проверка `Object.getOwnPropertyDescriptor` до чтения | `security.test.cjs`, `sdk.test.cjs`, `scenes.test.cjs` |
| DoS через размер/глубину сцены | JSON > 16 КБ, > 64 keyframes, `motifCount` вне `1..5` | `SCENE_LIMITS` проверяется в байтах UTF-8 **до** `JSON.parse` | `security.test.cjs`, `scenes.test.cjs` |
| Инъекция кода (GLSL / DSP / XSS) | Передача произвольного шейдера, worklet-кода, `eval`/`innerHTML` | Замкнутые белые списки `TRUSTED_SHADER_CATALOG`, `TRUSTED_AUDIO_PROGRAMS`, `AUDIO_INSTRUMENT_IDS`, `VISUAL_*_IDS`; статический запрет `eval`/`Function`/`innerHTML` | `security.test.cjs`, `graphics.test.cjs`, `audio.test.cjs` |
| Неконтролируемый звук / `NaN`-взрыв | Подача `NaN`/`Infinity`/`1e30` в DSP, обратная связь > 1 | `SafetyLimiter` (`-1 dBFS = 0.891`, DC-blocker 20 Гц, slew-rate `<= 0.12/сэмпл`, fail-safe mute), санация всех DSP-примитивов, feedback `<= 0.72` | `audio.test.cjs`, `security.test.cjs` |
| Нарушение порядка команд и гонки | Вызов `start`/`update` до `prepare`, гонка `stop`/`update`, повторный вход | 10-состояний FSM, 64/32-битный `SessionGate`, FIFO-шина с изоляцией исключений, схема дедлайнов `500 + 500 мс` | `lifecycle.test.cjs`, `time-sync.test.cjs`, `security.test.cjs` |
| Утечки состояния и ПДн | Сохранение пользовательских данных после сессии или экспорт лишних полей | Эфемерность (`dispose()` обнуляет `scene === null`), канонический `exportScene` без ПДн и настроек устройства, запрет `localStorage`/`indexedDB`/`fetch` | `scenes.test.cjs`, `security.test.cjs` |
| Supply-chain компрометация | Уязвимые транзитивные npm-зависимости, подмена пакета | **0 runtime-зависимостей** в `@edinstvo/sense`, публикация исключительно через GitHub Actions **OIDC Trusted Publishing + Sigstore Provenance**, закреплённые SHA-256 actions | `security.test.cjs`, `.github/workflows/publish.yml` |
| Постквантовая криптография (ADR-0003) | Введение классических не-PQC алгоритмов | Статическая проверка отсутствия `crypto.subtle` / `node:crypto` в `packages/**`; любые будущие криптопримитивы обязаны использовать NIST PQC (`ML-KEM`, `ML-DSA`, `SLH-DSA`) | `security.test.cjs` |

## 3. Результаты аудита и устранённые ранее дефекты

- **Критические и высокоприоритетные уязвимости:** **0 открытых**.
- Ранее выявленные и устранённые в рамках аудитов подсистем:
  - NaN-poisoning в `createOscillator`, `createStateVariableFilter`, `createParamSmoother`, `createSpatialDelay` — устранено с регрессионными тестами (PR #32);
  - Выход `numFrames` за границы буферов `outL`/`outR` — устранено через `safeFrames` (PR #32);
  - Потеря/двойная компенсация `outputLatency` и гонки 32/64-битного `SessionGate` — устранено (PR #18, #19).

## 4. Отчёт об остаточных рисках

Следующие риски лежат вне контроля JavaScript/браузерной песочницы и явно документируются:
1. **Физическая громкость (SPL):** программный лимитер ограничивает цифровой сигнал до `-1 dBFS`, но не может контролировать аппаратную громкость усилителя/наушников пользователя.
2. **Аппаратные драйверы WebGL2/ОС:** сбои видеодрайверов приводят к `WEBGL_lose_context` (движок безопасно переходит в `interrupted` и восстанавливается при `handleContextRestored`).
3. **Заголовки COOP/COEP на хосте:** при отсутствии `SharedArrayBuffer` синхронизация деградирует до однопоточного/32-битного режима с сохранением безопасности контрактов.
4. **Фоточувствительность:** пастельные палитры и ограниченные скорости `motion`/`rhythm` исключают резкие стробоскопические вспышки, однако хост-приложение должно уважать `prefers-reduced-motion`.
