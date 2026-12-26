# Фундамент графической подсистемы (`packages/graphics`)

Документ фиксирует архитектуру графической подсистемы `packages/graphics`, контракты WebGL2 backend, менеджеры шейдеров и GPU-ресурсов, контроллер адаптивного качества, аварийный CSS-fallback, восстановление контекста и результаты живого браузерного прогона (Issue #9, [ADR-0008](DECISIONS.md#adr-0008--фундамент-графической-подсистемы-webgl2-адаптивное-качество-и-fallback)).

## 1. Архитектура и границы

Пакет `packages/graphics` реализует контракт `GraphicsBackend` / `PreparedGraphics` из `packages/runtime` и в графе зависимостей зависит **только от `runtime`** (`docs/architecture/check.cjs`).

- **`types.ts`** — структурный интерфейс `WebGL2LikeContext` (совместим со стандартным браузерным `WebGL2RenderingContext` без привязки к `lib.dom`), `CssFallbackSurface`, `GraphicsTelemetry` и жёсткие лимиты `GRAPHICS_LIMITS`.
- **`shaders.ts`** — `createShaderManager`, замкнутый реестр доверенных шейдеров `TRUSTED_SHADER_CATALOG` и встроенный процедурный GLSL ES 3.00 генератор `sense.graphics.foundation.v1`.
- **`resources.ts`** — `createResourceManager` для переиспользования и учёта `WebGLBuffer`, `WebGLTexture`, `WebGLVertexArrayObject` с полным освобождением.
- **`quality.ts`** — `probeGraphicsCapabilities`, `createQualityController` (ступенчатая деградация с гистерезисом и встроенный планировщик 60 / 30 FPS).
- **`fallback.ts`** — облегчённый аварийный `createCssFallbackBackend` при отсутствии WebGL2.
- **`backend.ts`** — `createGraphicsBackend` (WebGL2 + автоматический выбор fallback + обработка `webglcontextlost` / `webglcontextrestored`).

## 2. Безопасность и лимиты (`GRAPHICS_LIMITS`)

| Лимит | Значение | Назначение |
|---|---|---|
| `maxShaders` | `16` | Предел одновременно скомпилированных программ |
| `maxBuffers` | `32` | Предел активных GPU-буферов |
| `maxTextures` | `16` | Предел активных текстур |
| `maxVaos` | `16` | Предел активных VAO |
| `maxTextureDimension` | `2048` px | Ограничение размера текстуры по стороне |
| `maxShaderSourceBytes` | `32 768` байт | Ограничение размера исходника шейдера |
| `minResolutionScale` / `maxResolutionScale` | `0.5` .. `2.0` | Границы адаптивного масштабирования буфера |

- **Запрет недоверенных шейдеров:** компилируются только программы из замкнутого белого списка `TRUSTED_SHADER_CATALOG`; любые посторонние `programId` отклоняются с `profile-program-unavailable` до создания GPU-объектов.
- **Отсутствие утечек ресурсов:** промежуточные `WebGLShader` удаляются сразу после линковки; при ошибке компиляции/линковки все созданные объекты очищаются немедленно; `dispose()` обнуляет все счётчики (`activeShaders === 0`, `activeBuffers === 0`, `activeTextures === 0`, `activeVaos === 0`).

## 3. Адаптивное качество и Fallback

- **Ступенчатая деградация (`createQualityController`):**
  - `high`: `complexityTier = 2` (4 октавы), `resolutionScale = min(1.5, max(1, dpr))`, `targetFps = 60` (`30` при `reducedMotion`).
  - `medium`: `complexityTier = 1` (3 октавы), `resolutionScale = min(1, dpr)`, `targetFps = 60`.
  - `low`: `complexityTier = 0` (2 октавы), `resolutionScale = 0.5`, `targetFps = 30` (render scheduler мягко пропускает промежуточные кадры без нарушения общей временной модели и синхронизации звука).
- **Аварийный CSS-fallback (`createCssFallbackBackend`):**
  - Активируется при `gl === null`, если хост передал `cssFallbackSurface`.
  - Сохраняет семантику 11 параметров и синхронную временную шкалу `at: SessionSeconds` через радиальный градиент.
  - **Ограничения (не обещается эквивалентное качество):** отсутствие процедурного шума/октав и сложных пространственных искажений WebGL2; режим предназначен только как мягкий аварийный fallback.
  - Если отсутствуют и WebGL2, и `cssFallbackSurface`, `prepare()` безопасно завершается с `{ ok: false, error: { code: 'unsupported-device' } }` без выделения ресурсов.

## 4. Живой браузерный прогон и предварительные замеры

- **Среда:** macOS, Google Chrome (ANGLE / Metal, `WebKit WebGL`, `MAX_TEXTURE_SIZE = 16384`), 960×540, `sense.graphics.foundation.v1` (GLSL ES 3.00 — многослойные domain-warped шёлковые вуали с хроматической дисперсией и акварельным зерном).
- **Результаты замеров:**
  - Предварительная компиляция и линковка шейдера: **9.8 мс**.
  - Отрисовано 60 живых кадров с динамической интерполяцией параметров (`energy: 0.35 → 0.85`, `warmth: 0.10 → 0.25`): **p50 < 1 мс**, **p95 < 1 мс** (`gl.finish()`).
  - Потеря и восстановление контекста (`WEBGL_lose_context` → `webglcontextlost` → `webglcontextrestored` → перекомпиляция и рендер): **PASS** (`centerPixelBefore: [180, 208, 232, 255]`, `centerPixelAfterRecovery: [176, 199, 239, 255]`).
- **Снимок живого WebGL2-рендера:** ![WebGL2 Foundation Live Frame](assets/graphics-foundation-live.png)
- **Непроверенное (отнесено к #11):** длительный 30-минутный замер энергопотребления и термостабильности на физических iOS Safari / Android устройствах.

## 5. Traceability критериев приёмки (Issue #9)

| Критерий приёмки | Реализация | Независимый тест | Команда проверки | Фактический результат | Артефакт |
|---|---|---|---|---|---|
| Базовый WebGL2 backend и абстракция | `packages/graphics/src/backend.ts`, `types.ts` | `graphics.test.cjs`: интеграция с `PublicEngine`, `draw`, `dispose` | `npm --prefix docs/architecture test` | 114/114 тестов пройдены | `packages/graphics/src/backend.ts` |
| Менеджеры шейдеров и ресурсов (предкомпиляция, переиспользование, лимиты, очистка) | `packages/graphics/src/shaders.ts`, `resources.ts` | `graphics.test.cjs`: белый список, ошибки компиляции/линковки, лимиты буферов/текстур, нулевой остаток | `npm --prefix docs/architecture test` | PASS | `packages/graphics/src/shaders.ts`, `resources.ts` |
| Тестовый генератор и динамические параметры | `FOUNDATION_SHADER_ID` (GLSL ES 3.00), `interpolateParametersAt` | `graphics.test.cjs` + живой прогон в Google Chrome | `npm --prefix docs/architecture test` + Chrome WebGL2 | PASS (`compileMs: 31.3ms`, `nonBlankFrame: true`) | `docs/assets/graphics-foundation-live.png` |
| Адаптивное качество и render scheduler | `packages/graphics/src/quality.ts` | `graphics.test.cjs`: `high → medium → low` с гистерезисом, пропуск кадров на 30 FPS | `npm --prefix docs/architecture test` | PASS | `packages/graphics/src/quality.ts` |
| Проверка fallback и восстановления контекста | `packages/graphics/src/fallback.ts`, `backend.ts` | `graphics.test.cjs` (`CSS fallback`, `unsupported-device`, `handleContextLost`/`Restored`) + Chrome `WEBGL_lose_context` | `npm --prefix docs/architecture test` + Chrome WebGL2 | PASS (`contextLossRecovered: true`) | `packages/graphics/src/fallback.ts` |
