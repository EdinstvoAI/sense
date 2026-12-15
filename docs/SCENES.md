# Формат сцены, сериализация, эфемерность и воспроизводимость

Документ описывает универсальный версионируемый формат генеративной аудиовизуальной сцены (`packages/scenes`), правила миграций, каноническую сериализацию/десериализацию, политику эфемерности сессии и модель воспроизводимости (Issue #8, [ADR-0007](DECISIONS.md#adr-0007--формат-сцены-v1-миграции-эфемерность-и-воспроизводимость)).

## 1. Схема `SceneV1`

Художественная конфигурация строго отделена от технических настроек устройства (`volume`, `quality`, `fps`, `sampleRate`) и персональных данных (`userId`, `email`, `author`, `notes`): любые посторонние поля, аксессоры и функции отклоняются.

```ts
interface SceneV1 {
  readonly version: 1;
  readonly seed: number; // целое беззнаковое 32-битное: 0 .. 4294967295
  readonly context: {
    readonly version: 1;
    readonly profile: ProfileId; // один из 7 объявленных профилей
    readonly parameters: SemanticParameters; // все 11 параметров в [0, 1]
  };
  readonly timeline?: readonly SceneKeyframeV1[]; // опционально
}

interface SceneKeyframeV1 {
  readonly atSeconds: number;         // 0 < atSeconds <= 1800, строго возрастает и не перекрывает предыдущий переход
  readonly transitionSeconds: number; // 0 <= transitionSeconds <= 300, atSeconds + transitionSeconds <= 1800
  readonly easing: 'linear' | 'smoothstep' | 'ease-in-out';
  readonly parameters: Partial<SemanticParameters>; // непустое подмножество из 11 параметров в [0, 1]
}
```

## 2. Лимиты размера и вычислительной сложности (`SCENE_LIMITS`)

| Лимит | Значение | Назначение |
|---|---|---|
| `maxSerializedBytes` | `16 384` байт (16 КБ UTF-8) | Проверяется **до** `JSON.parse` для защиты от OOM / CPU DoS |
| `maxKeyframes` | `64` | Ограничение числа ключевых кадров `timeline` |
| `maxDurationSeconds` | `1 800` с (30 мин) | Согласовано с целевым горизонтом непрерывной сессии |
| `maxTransitionSeconds` | `300` с (5 мин) | Максимальная длительность одного перехода |
| `maxSeed` | `0xFFFFFFFF` (`4 294 967 295`) | Беззнаковое 32-битное целое для кросс-платформенного PRNG |

Дополнительно при десериализации (`importScene`) блокируются ключи prototype pollution (`__proto__`, `constructor`, `prototype`), повреждённый JSON, разреженные массивы и неперечисляемые свойства.

## 3. Версионирование и миграции (`migrateScene`)

- **Актуальная версия:** `SCENE_SCHEMA_VERSION = 1`.
- **Миграция `v0 → v1`:** плоский legacy-формат `{ version: 0, profile, parameters, seed }` автоматически преобразуется в канонический `SceneV1` с последующей строгой валидацией всех полей (посторонние поля и ПДн в `v0` тоже отклоняются).
- **Будущие неизвестные версии (`version > 1`):** fail-closed с кодом `unsupported-version` — движок никогда не отбрасывает неизвестные поля молча.
- **Некорректные версии (`< 0`, дробные, `NaN`, не-числа):** `invalid-input` с причиной `invalid-version`.

## 4. Явный экспорт и эфемерность сессии

- **Эфемерность:** временное состояние генерации (`position`, история переходов `TransitionHistory`, активные выходы WebGL/AudioWorklet) существует только в памяти активной сессии. При `stop()` освобождаются выходы и очищается история переходов; при `dispose()` обнуляется `scene`, `currentParameters` и все подписки. Движок не использует `localStorage`, `IndexedDB` или облачное сохранение истории исполнения.
- **Явный экспорт (`exportScene` / `engine.exportScene()`):** по явному запросу хоста экспортирует только декларативную конфигурацию (`SceneV1` + `seed`) в канонический JSON (фиксированный порядок ключей, нормализация `-0 → 0`). Хранение экспортированной строки — ответственность внешнего приложения.
- **Будущая подпись/верификация сцен:** если в потребителях или внешних протоколах потребуется криптографическая подпись экспортированных сцен, применяется политика постквантовой криптографии по [ADR-0003](DECISIONS.md#adr-0003--политика-постквантовой-криптографии) (NIST PQC: ML-DSA / SLH-DSA).

## 5. Воспроизводимость

- Воспроизводимость определяется на уровне **математической структуры и художественного результата** (без требования попиксельной идентичности между разными GPU/драйверами):
  - `createSeededRng(seed)` — детерминированный 32-битный `mulberry32` PRNG;
  - `evaluateSceneAt(scene, sessionSeconds)` — чистая детерминированная функция расчёта 11 семантических параметров в любой момент времени по `timeline` и `easing`;
  - `computeSceneStructuralSignature(scene)` и `compareSceneSignatures(a, b, tolerance = 1e-6)` — проверка совпадения математической структуры в заданной погрешности после цикла `exportScene → importScene`.

## 6. Traceability критериев приёмки (Issue #8)

| Критерий приёмки | Реализация | Независимый тест | Команда проверки | Фактический результат | Артефакт |
|---|---|---|---|---|---|
| Типизированные контракты и схема `SceneV1` (профиль, 11 параметров, `seed`, `timeline`) | `packages/scenes/src/schema.ts`, `docs/architecture/contracts/scenes.ts` | `scenes.test.cjs`: границы `seed`, `timeline`, заморозка, обратная совместимость | `npm --prefix docs/architecture test` | 109/109 тестов пройдены | `packages/scenes/src/schema.ts` |
| Отделение от тех. настроек, ПДн и исполняемого кода + лимиты сложности/размера | `packages/scenes/src/schema.ts`, `serialization.ts` (`SCENE_LIMITS`) | `scenes.test.cjs`: отклонение `volume`, `quality`, `userId`, `author`, `> maxKeyframes`, `> 16 КБ`, `__proto__`, геттеры | `npm --prefix docs/architecture test` | PASS | `packages/scenes/src/serialization.ts` |
| Версионирование и миграции | `packages/scenes/src/migrations.ts` (`migrateScene`) | `scenes.test.cjs`: `v0 → v1`, `v2 → unsupported-version`, `-1 → invalid-version` | `npm --prefix docs/architecture test` | PASS | `packages/scenes/src/migrations.ts` |
| Явный экспорт и восстановление + эфемерность сессии | `packages/scenes/src/serialization.ts`, `packages/sdk/src/sdk.ts` (`exportScene`), `packages/runtime/src/lifecycle.ts` | `scenes.test.cjs`: канонический round-trip, интеграция с `PublicEngine`, `dispose()` обнуляет `scene` | `npm --prefix docs/architecture test` | PASS | `docs/architecture/scenes.test.cjs` |
| Воспроизводимость математической структуры в заданной погрешности | `packages/scenes/src/evaluator.ts` (`evaluateSceneAt`, `createSeededRng`, `computeSceneStructuralSignature`) | `scenes.test.cjs`: проверка `linear`/`smoothstep`/`ease-in-out`, PRNG, `compareSceneSignatures(..., 1e-9)` | `npm --prefix docs/architecture test` | PASS | `packages/scenes/src/evaluator.ts` |
| Документированная схема и ADR | `docs/SCENES.md`, `docs/DECISIONS.md` (ADR-0007) | Ревью документации и графа импортов | `npm --prefix docs/architecture test` | Актуально | `docs/SCENES.md`, `docs/DECISIONS.md` |
