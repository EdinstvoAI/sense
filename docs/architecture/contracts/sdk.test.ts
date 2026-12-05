import type { Engine, ProfileId, SceneV1, SemanticParameters } from './sdk.js';

const parameters: SemanticParameters = {
  energy: 0.3,
  valence: 0.6,
  tension: 0.2,
  warmth: 0.5,
  depth: 0.7,
  density: 0.4,
  organic: 0.6,
  motion: 0.5,
  complexity: 0.4,
  rhythm: 0.5,
  variation: 0.2,
};

const profiles: Record<ProfileId, true> = {
  fluid: true,
  geometric: true,
  organic: true,
  atmospheric: true,
  abstract: true,
  particle: true,
  resonance: true,
};

const scene: SceneV1 = { version: 1, context: { version: 1, profile: 'fluid', parameters }, seed: 1 };
declare const engine: Engine;
void engine.prepare(scene);
void profiles;

// @ts-expect-error Обновление требует все 11 параметров.
void engine.updateParameters({ energy: 0.5 });
// @ts-expect-error Сцена принимает только объявленные профили.
const unknownProfile: ProfileId = 'custom';
// @ts-expect-error Сцена принимает только поддерживаемые версии.
const unknownVersion: SceneV1 = { ...scene, version: 2 };
// @ts-expect-error SDK возвращает снимок только для чтения.
engine.snapshot().state = 'running';
// @ts-expect-error Публичный SDK закрывает доступ к объектам адаптеров.
engine.graphics.draw(0);

// Оба метода SDK сохраняют детали ошибок после сужения по code.
async function checkValidationError(result: ReturnType<Engine['prepare']>) {
  const outcome = await result;
  if (outcome.ok) return;
  if (outcome.error.code === 'invalid-input') {
    const path: string = outcome.error.path;
    const reason: string = outcome.error.reason;
    void [path, reason];
  }
  if (outcome.error.code === 'unsupported-version') {
    const path: string = outcome.error.path;
    const version: number = outcome.error.version;
    void [path, version];
  }
}

void checkValidationError(engine.prepare(scene));
void checkValidationError(engine.updateParameters(parameters));
