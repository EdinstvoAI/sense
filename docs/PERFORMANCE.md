# Производительность, нагрузочные испытания и Quality Gates (Issue #11)

Документ фиксирует измеримые бюджеты производительности, матрицу тестовых сценариев и устройств, автоматизированные бенчмарки и условия блокировки релиза Edinstvo Sense.

## 1. Измеримые бюджеты (Performance Budgets)

| Метрика | Целевой бюджет | Критический порог (блокирует релиз) | Способ проверки |
| --- | --- | --- | --- |
| Инициализация (`prepare` + компиляция шейдера) | `< 150 мс` | `> 500 мс` | `performance.test.cjs` + живой Chrome |
| Время аудио-кванта (128 сэмплов @ 48 кГц = 2.67 мс) | `< 0.5 мс` (запас > 5×) | `> 1.6 мс` (60% бюджета) | `performance.test.cjs` (5000 квантов) |
| Бюджет кадра графики (High / Adaptive Low) | `16.6 мс` (60 FPS) / `33.3 мс` (30 FPS) | устойчиво `> 33.3 мс` | `createQualityController` + Chrome |
| Оценка 30-минутной шкалы (1801 срез + матрица профилей) | `< 100 мс` | `> 300 мс` | `performance.test.cjs` |
| Утечки GPU / Audio / Session после `dispose()` | `0` ресурсов (`activeShaders/Buffers/Vaos/Nodes === 0`) | `> 0` | `performance.test.cjs` (20 циклов) |
| Аудио-артефакты (`NaN` / `Infinity` / клиппинг `> -1 dBFS`) | `0` | `>= 1` | `audio.test.cjs` + `performance.test.cjs` |

## 2. Матрица сценариев верификации

1. **Контрактные и AST-проверки (`check.cjs`, `architecture.test.cjs`):** 8 пакетов, однонаправленный граф зависимостей `core → parameters → scenes → profiles → runtime → graphics → audio → sdk → studio`.
2. **Семантика и профили (`semantic-context.test.cjs`, `profiles.test.cjs`, `parameter-matrix.test.cjs`):** 11 параметров, 7 профилей, 77 сочетаний (154 инварианта), защита от конфликтов и дрейфа `variation`.
3. **Жизненный цикл и синхронизация (`lifecycle.test.cjs`, `time-sync.test.cjs`, `session-gate.test.cjs`):** 10 состояний FSM, 64/32-битный `SessionGate`, гонки `start`/`stop`/`update`, 30-минутная шкала без накопления дрейфа.
4. **Графика и конструктор (`graphics.test.cjs`):** 4 фона × 5 мотивов × 4 оптики × `motifCount: 1..5`, `setViewport`, `WEBGL_lose_context`, CSS-фоллбэк, 60/30 FPS деградация.
5. **Звук и 5 инструментов (`audio.test.cjs`, `performance.test.cjs`):** 5000 непрерывных квантов, 4-аккордовая прогрессия + слайд-бас, 5 инструментов, `SafetyLimiter`, защита от `NaN`-poisoning, прерывания ОС.
6. **Живой браузерный прогон (Google Chrome / Metal ANGLE):** WebGL2 + `OfflineAudioContext` / `AudioWorklet` (`480` кадров + 20 с стерео 48 кГц, `glErrors: 0`, `nonFinite: 0`, `peak: 0.2793`).

## 3. Матрица целевых устройств и браузеров

| Класс устройств | Браузер / движок | Целевой режим | Фоллбэк |
| --- | --- | --- | --- |
| Desktop (macOS / Windows / Linux) | Chrome, Safari, Firefox, Edge | WebGL2 `high` (60 FPS) + `AudioWorklet` | CSS-fallback / 32-bit `SessionGate` |
| Mobile High-End (iOS / Android) | Safari iOS, Chrome Android | WebGL2 `high`/`medium` (60 FPS) + `AudioWorklet` | Адаптивное снижение до 30 FPS + recovery после звонков |
| Mobile Low-Power / Reduced Motion | Safari / Chrome (`prefers-reduced-motion`) | WebGL2 `low` (30 FPS, 3 октавы FBM) | `createCssFallbackBackend` |

## 4. Условия блокировки релиза (Release Quality Gates)

Релиз **блокируется**, если не выполнено хотя бы одно условие:
- Падение любой проверки в `npm test` (AST-границы, строгий TypeScript `neutral`/`browser`/`build`, unit/regression/performance/security тесты);
- Нарушение любого бюджета производительности из раздела 1;
- Наличие `glErrors > 0` или `nonFinite > 0` в живом браузерном прогоне графики/звука;
- Открытые критические или высокоприоритетные уязвимости из [SECURITY-AUDIT.md](SECURITY-AUDIT.md).

## 5. Остаточные полевые замеры

Автоматизированные CI-бенчмарки не заменяют длительные полевые термотесты на физических мобильных устройствах (iOS Safari / Android Chrome при 30–60-минутных сессиях и низком заряде батареи). Их следует проводить перед публичным релизом потребительских приложений (например, «Истина»).
