import { invalidInput, readOwnFields } from '../../core/src/index.js';
import type { Result } from '../../core/src/index.js';
import { SCENE_SCHEMA_VERSION, validateScene } from './schema.js';
import type { SceneError, SceneV1 } from './schema.js';

const LEGACY_V0_FIELDS = ['version', 'profile', 'parameters', 'seed'] as const;

/**
 * Мигрирует сцену из поддерживаемых старых версий формата к актуальной версии (v1):
 * - v0 (плоский формат без вложенного context) -> v1 с полной строгой валидацией,
 * - v1 -> валидация без изменений,
 * - будущие неизвестные версии (> 1) -> fail-closed (unsupported-version).
 */
export function migrateScene(input: unknown, path = '$'): Result<SceneV1, SceneError> {
  const versionPath = `${path}.version`;
  const header = readOwnFields(input, ['version'], path, { allowExtra: true });
  if (!header.ok) return header;

  const { version } = header.value;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    return invalidInput(versionPath, 'invalid-version');
  }

  if (version === SCENE_SCHEMA_VERSION) {
    return validateScene(input, path);
  }

  if (version === 0) {
    const legacy = readOwnFields(input, LEGACY_V0_FIELDS, path);
    if (!legacy.ok) return legacy;
    const upgraded = {
      version: SCENE_SCHEMA_VERSION,
      seed: legacy.value.seed,
      context: {
        version: 1,
        profile: legacy.value.profile,
        parameters: legacy.value.parameters,
      },
    };
    return validateScene(upgraded, path);
  }

  return {
    ok: false,
    error: { code: 'unsupported-version', path: versionPath, version },
  };
}
