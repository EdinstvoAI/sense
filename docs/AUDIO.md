# Фундамент звуковой подсистемы (`packages/audio`)

Реализация [Issue #10](https://github.com/EdinstvoAI/sense/issues/10) — энергоэффективный процедурный синтез звука в реальном времени, синхронный графической подсистеме и совместимый с `RuntimeLifecycle` (`packages/runtime`) и `createPublicEngine` (`packages/sdk`).

## Модули пакета

- `packages/audio/src/types.ts` — нейтральные (без `lib.dom`) интерфейсы `AudioContextLike`, `AudioWorkletNodeLike`, `ManagedAudioBackend`, `AudioTelemetry` и жёсткие лимиты `AUDIO_LIMITS`.
- `packages/audio/src/dsp.ts` — zero-alloc генераторы шума (белый, розовый Paul Kellet, коричневый с утечкой), фазово-стабильные осцилляторы (`sine`, `triangle`, band-limited PolyBLEP `saw`), устойчивый 2-полюсный TPT SVF-фильтр (`lowpass`, `bandpass`, `highpass`), сглаживатель параметров `ParamSmoother` и предвыделенный стерео-дилей `SpatialDelay` с ограничением обратной связи (`feedback <= 0.72`).
- `packages/audio/src/limiter.ts` — `createSafetyLimiter`: DC-blocker (20 Гц), детектор `NaN`/`Infinity`/всплесков (`|x| > 16`) с немедленным fail-safe mute, мягкий пик-лимитер `-1 dBFS` (`0.891`) и slew-rate guard (`maxSlewPerSample = 0.12`).
- `packages/audio/src/quality.ts` — `createAudioQualityController`: адаптивная сложность (`high` / `medium` / `low`) с гистерезисом по 60% бюджета кванта (128 сэмплов).
- `packages/audio/src/processor.ts` — замкнутый реестр доверенных программ `TRUSTED_AUDIO_PROGRAMS` (`sense.audio.foundation.v1`), `createSenseAudioProcessor` и автономный исходник `AUDIO_WORKLET_PROCESSOR_SOURCE` для браузерного `AudioWorklet`.
- `packages/audio/src/backend.ts` — `createAudioBackend`: реализация `AudioBackend` / `PreparedAudio` (`prepare`, `arm`, `activate`, `anchor`, `stageParameters`, `pause`, `silence`, `dispose`), обработка системных прерываний (`handleInterruption`, `handleResume`).

## Безопасность и ограничения

- Произвольный DSP-код извне запрещён: принимаются только идентификаторы из замороженного `TRUSTED_AUDIO_PROGRAMS`.
- При критическом сбое (неконечные значения, сбой worklet, прерывание ОС) приоритет отдаётся безопасной тишине без щелчков и резкого восстановления.
- **Важно:** программный лимитер ограничивает цифровой сигнал до `-1 dBFS` (`0.891`), но не гарантирует физическое звуковое давление (SPL) на аппаратном уровне всех устройств.
- Полевые замеры 30-минутной термостабильности и энергопотребления на физических iOS/Android устройствах запланированы в [Issue #11](https://github.com/EdinstvoAI/sense/issues/11).

## Проверки

```bash
npm --prefix docs/architecture test
```
