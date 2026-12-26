import { canRunCommandInState, invalidInput } from '../../core/src/index.js';
import type { EngineError, EngineState, Result, SessionSeconds } from '../../core/src/index.js';
import { validateSemanticParameters } from '../../parameters/src/index.js';
import type { SemanticParameters } from '../../parameters/src/index.js';
import type { ProfileRegistry } from '../../profiles/src/index.js';
import { exportScene } from '../../scenes/src/index.js';
import { createRuntimeLifecycle } from '../../runtime/src/index.js';
import type {
  AudioBackend,
  EngineEvent,
  EngineSnapshot,
  GraphicsBackend,
  RuntimeClock,
  RuntimeTimeouts,
  SessionGate,
} from '../../runtime/src/index.js';
import { createLoadDiagnostics } from './diagnostics.js';
import type {
  EffectiveOperationalLimits,
  LoadAssessment,
  LoadDiagnosticsOptions,
  QualityPreference,
} from './diagnostics.js';
import { SDK_LIMITS, isPlainRecord, normalizeUntrustedRecord } from './limits.js';

export type { EffectiveOperationalLimits, QualityPreference };

export interface PublicEngineOptions {
  readonly quality?: QualityPreference;
  readonly volume?: number;
  readonly registry: ProfileRegistry;
  readonly graphics: GraphicsBackend;
  readonly audio: AudioBackend;
  readonly clock: RuntimeClock;
  readonly timeouts?: RuntimeTimeouts;
  readonly diagnostics?: LoadDiagnosticsOptions;
  readonly maxInstances?: number;
  readonly minPrepareIntervalMs?: number;
  readonly maxEventChainDepth?: number;
  readonly onListenerError?: (error: unknown) => void;
  readonly onRecursionLimit?: (limit: number) => void;
  readonly createGate?: () => SessionGate | null;
}

export interface PublicEngine {
  prepare(input?: unknown): Promise<Result<void, EngineError>>;
  start(): Promise<Result<void, EngineError>>;
  pause(): Promise<Result<void, EngineError>>;
  resume(): Promise<Result<void, EngineError>>;
  stop(): Promise<Result<void, EngineError>>;
  dispose(): Promise<Result<void, EngineError>>;
  updateParameters(parameters: unknown): Promise<Result<void, EngineError>>;
  handleHostInterruption(source?: 'host' | 'graphics' | 'audio'): void;
  reportFrameMetric(frameMs: number, dropped?: boolean): LoadAssessment;
  reportAudioMetric(overBudget: boolean): LoadAssessment;
  diagnostics(): LoadAssessment;
  exportScene(): Result<string, EngineError>;
  snapshot(): EngineSnapshot;
  subscribe(listener: (event: EngineEvent) => void): () => void;
}

const VALID_QUALITIES = new Set<string>(['adaptive', 'low', 'high']);
let activeInstancesCount = 0;

export function getActiveEngineInstancesCount(): number {
  return activeInstancesCount;
}

function readOwnDataField(record: Record<string, unknown>, key: string): Result<unknown, EngineError> {
  if (!Object.hasOwn(record, key)) return { ok: true, value: undefined };
  const desc = Object.getOwnPropertyDescriptor(record, key);
  if (!desc || !desc.enumerable || !Object.hasOwn(desc, 'value')) {
    return invalidInput(`$.${key}`, 'invalid-property');
  }
  return { ok: true, value: desc.value };
}

function validateTechnicalOptions(input: unknown): Result<{
  readonly quality: QualityPreference;
  readonly volume: number;
  readonly maxInstances: number;
  readonly minPrepareIntervalMs: number;
  readonly options: PublicEngineOptions;
}, EngineError> {
  try {
    if (!isPlainRecord(input, true)) {
      return invalidInput('$', 'expected-record');
    }

    const qualityField = readOwnDataField(input, 'quality');
    if (!qualityField.ok) return qualityField;
    const quality = qualityField.value === undefined ? 'adaptive' : qualityField.value;
    if (typeof quality !== 'string' || !VALID_QUALITIES.has(quality)) {
      return invalidInput('$.quality', 'invalid-property');
    }

    const volumeField = readOwnDataField(input, 'volume');
    if (!volumeField.ok) return volumeField;
    const volume = volumeField.value === undefined ? 1 : volumeField.value;
    if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 1) {
      return invalidInput('$.volume', 'out-of-range');
    }

    const maxInstancesField = readOwnDataField(input, 'maxInstances');
    if (!maxInstancesField.ok) return maxInstancesField;
    const maxInstances = maxInstancesField.value === undefined ? SDK_LIMITS.maxInstances : maxInstancesField.value;
    // Пользовательская настройка может только ужесточать глобальный предел SDK_LIMITS.maxInstances.
    if (
      typeof maxInstances !== 'number'
      || !Number.isInteger(maxInstances)
      || maxInstances < 1
      || maxInstances > SDK_LIMITS.maxInstances
    ) {
      return invalidInput('$.maxInstances', 'out-of-range');
    }

    const minPrepareField = readOwnDataField(input, 'minPrepareIntervalMs');
    if (!minPrepareField.ok) return minPrepareField;
    const minPrepareIntervalMs = minPrepareField.value === undefined ? SDK_LIMITS.minPrepareIntervalMs : minPrepareField.value;
    if (typeof minPrepareIntervalMs !== 'number' || !Number.isFinite(minPrepareIntervalMs) || minPrepareIntervalMs < 0) {
      return invalidInput('$.minPrepareIntervalMs', 'out-of-range');
    }

    const registryField = readOwnDataField(input, 'registry');
    if (!registryField.ok) return registryField;
    const graphicsField = readOwnDataField(input, 'graphics');
    if (!graphicsField.ok) return graphicsField;
    const audioField = readOwnDataField(input, 'audio');
    if (!audioField.ok) return audioField;
    const clockField = readOwnDataField(input, 'clock');
    if (!clockField.ok) return clockField;

    if (!registryField.value || !graphicsField.value || !audioField.value || !clockField.value) {
      return invalidInput('$', 'missing-field');
    }

    const timeoutsField = readOwnDataField(input, 'timeouts');
    if (!timeoutsField.ok) return timeoutsField;
    let normalizedTimeouts: RuntimeTimeouts | undefined;
    if (timeoutsField.value !== undefined) {
      const checkedTimeouts = normalizeUntrustedRecord(timeoutsField.value, '$.timeouts');
      if (!checkedTimeouts.ok) return checkedTimeouts;
      normalizedTimeouts = checkedTimeouts.value as RuntimeTimeouts;
    }

    const diagnosticsField = readOwnDataField(input, 'diagnostics');
    if (!diagnosticsField.ok) return diagnosticsField;
    let normalizedDiagnostics: LoadDiagnosticsOptions | undefined;
    if (diagnosticsField.value !== undefined) {
      const checkedDiagnostics = normalizeUntrustedRecord(diagnosticsField.value, '$.diagnostics');
      if (!checkedDiagnostics.ok) return checkedDiagnostics;
      normalizedDiagnostics = checkedDiagnostics.value as LoadDiagnosticsOptions;
    }

    const maxChainField = readOwnDataField(input, 'maxEventChainDepth');
    if (!maxChainField.ok) return maxChainField;
    if (
      maxChainField.value !== undefined
      && (typeof maxChainField.value !== 'number' || !Number.isInteger(maxChainField.value) || maxChainField.value < 1)
    ) {
      return invalidInput('$.maxEventChainDepth', 'out-of-range');
    }

    const onListenerErrorField = readOwnDataField(input, 'onListenerError');
    if (!onListenerErrorField.ok) return onListenerErrorField;
    if (onListenerErrorField.value !== undefined && typeof onListenerErrorField.value !== 'function') {
      return invalidInput('$.onListenerError', 'expected-function');
    }

    const onRecursionLimitField = readOwnDataField(input, 'onRecursionLimit');
    if (!onRecursionLimitField.ok) return onRecursionLimitField;
    if (onRecursionLimitField.value !== undefined && typeof onRecursionLimitField.value !== 'function') {
      return invalidInput('$.onRecursionLimit', 'expected-function');
    }

    const createGateField = readOwnDataField(input, 'createGate');
    if (!createGateField.ok) return createGateField;
    if (createGateField.value !== undefined && typeof createGateField.value !== 'function') {
      return invalidInput('$.createGate', 'expected-function');
    }

    const copiedOptions: PublicEngineOptions = {
      quality: quality as QualityPreference,
      volume,
      maxInstances,
      minPrepareIntervalMs,
      registry: registryField.value as ProfileRegistry,
      graphics: graphicsField.value as GraphicsBackend,
      audio: audioField.value as AudioBackend,
      clock: clockField.value as RuntimeClock,
      timeouts: normalizedTimeouts,
      diagnostics: normalizedDiagnostics,
      maxEventChainDepth: maxChainField.value as number | undefined,
      onListenerError: onListenerErrorField.value as ((error: unknown) => void) | undefined,
      onRecursionLimit: onRecursionLimitField.value as ((limit: number) => void) | undefined,
      createGate: createGateField.value as (() => SessionGate | null) | undefined,
    };

    return {
      ok: true,
      value: {
        quality: quality as QualityPreference,
        volume,
        maxInstances,
        minPrepareIntervalMs,
        options: copiedOptions,
      },
    };
  } catch {
    return invalidInput('$', 'unreadable-record');
  }
}

interface PendingCoalescedUpdate {
  readonly parameters: SemanticParameters;
  readonly resolve: (result: Result<void, EngineError>) => void;
}

/**
 * Создаёт защищённый экземпляр публичного SDK Sense Engine:
 * - валидирует технические настройки и соблюдает жёсткий лимит активных экземпляров,
 * - нормализует и глубоко копирует недоверенный вход (включая cross-realm) до первого await,
 * - опирается на единую таблицу состояний canRunCommandInState из core и реактивно
 *   отменяет отложенные обновления при любом несовместимом переходе Runtime,
 * - динамически подстраивает операционные лимиты (rate-limit, coalescing-интервал и
 *   временные бюджеты атомарных операций) под текущую нагрузку LoadDiagnostics.
 */
export function createPublicEngine(inputOptions: PublicEngineOptions): Result<PublicEngine, EngineError> {
  const checked = validateTechnicalOptions(inputOptions);
  if (!checked.ok) return checked;

  const { options, quality, maxInstances, minPrepareIntervalMs } = checked.value;
  if (activeInstancesCount >= maxInstances) {
    return { ok: false, error: { code: 'capacity-exceeded' } };
  }

  const diagnostics = createLoadDiagnostics({
    ...options.diagnostics,
    qualityPreference: options.diagnostics?.qualityPreference ?? quality,
    baseMinPrepareIntervalMs: minPrepareIntervalMs,
    baseTimeouts: options.timeouts,
  });

  const runtime = createRuntimeLifecycle({
    registry: options.registry,
    graphics: options.graphics,
    audio: options.audio,
    clock: options.clock,
    timeouts: options.timeouts,
    resolveTimeouts: () => diagnostics.assessment().effectiveLimits.timeouts,
    maxEventChainDepth: options.maxEventChainDepth,
    onListenerError: options.onListenerError,
    onRecursionLimit: options.onRecursionLimit,
    createGate: options.createGate,
  });

  activeInstancesCount += 1;
  let slotReleased = false;
  let lastPrepareAtMs = Number.NEGATIVE_INFINITY;
  let lastUpdateAtMs = Number.NEGATIVE_INFINITY;
  let updateInFlight = false;
  let pendingUpdate: PendingCoalescedUpdate | null = null;
  let throttleTimerId: number | null = null;

  function releaseInstanceSlot(): void {
    if (slotReleased) return;
    slotReleased = true;
    activeInstancesCount = Math.max(0, activeInstancesCount - 1);
  }

  function clearThrottleTimer(): void {
    if (throttleTimerId === null) return;
    options.clock.clearTimeout(throttleTimerId);
    throttleTimerId = null;
  }

  function cancelPendingUpdate(): void {
    clearThrottleTimer();
    if (!pendingUpdate) return;
    const dropped = pendingUpdate;
    pendingUpdate = null;
    dropped.resolve({ ok: false, error: { code: 'cancelled' } });
  }

  // Единая реактивная синхронизация очереди обновлений с конечным автоматом Runtime:
  // при любом переходе в состояние, где updateParameters запрещён (включая прерывание из WebGL/AudioWorklet),
  // отложенное обновление немедленно отменяется.
  const unsubscribeStateGuard = runtime.subscribe((event) => {
    if (event.type !== 'state') return;
    if (!canRunCommandInState(event.snapshot.state, 'updateParameters')) {
      cancelPendingUpdate();
    }
  });

  function scheduleFlushOrPump(): void {
    if (updateInFlight || !pendingUpdate || throttleTimerId !== null) return;
    const currentState = runtime.snapshot().state;
    if (!canRunCommandInState(currentState, 'updateParameters')) {
      cancelPendingUpdate();
      return;
    }

    const minUpdateInterval = diagnostics.assessment().effectiveLimits.minUpdateIntervalMs;
    const now = options.clock.now();
    const elapsed = Number.isFinite(now) ? now - lastUpdateAtMs : Number.POSITIVE_INFINITY;
    const waitMs = minUpdateInterval > 0 && elapsed < minUpdateInterval
      ? Math.max(1, minUpdateInterval - elapsed)
      : 0;

    if (waitMs > 0) {
      throttleTimerId = options.clock.setTimeout(() => {
        throttleTimerId = null;
        scheduleFlushOrPump();
      }, waitMs);
      return;
    }

    const next = pendingUpdate;
    pendingUpdate = null;
    void pumpUpdate(next.parameters).then(
      next.resolve,
      () => next.resolve({ ok: false, error: { code: 'cancelled' } }),
    );
  }

  function pumpUpdate(parameters: SemanticParameters): Promise<Result<void, EngineError>> {
    updateInFlight = true;
    const now = options.clock.now();
    if (Number.isFinite(now)) {
      lastUpdateAtMs = now;
    }
    return runtime.updateParameters(parameters).finally(() => {
      updateInFlight = false;
      scheduleFlushOrPump();
    });
  }

  const engine: PublicEngine = Object.freeze({
    prepare(input?: unknown): Promise<Result<void, EngineError>> {
      if (!canRunCommandInState(runtime.snapshot().state, 'prepare')) {
        return runtime.prepare(undefined);
      }
      cancelPendingUpdate();
      const now = options.clock.now();
      const effectivePrepareInterval = diagnostics.assessment().effectiveLimits.minPrepareIntervalMs;
      if (!Number.isFinite(now) || now - lastPrepareAtMs < effectivePrepareInterval) {
        return Promise.resolve({ ok: false, error: { code: 'capacity-exceeded' } });
      }
      if (input !== undefined) {
        const normalized = normalizeUntrustedRecord(input, '$');
        if (!normalized.ok) return Promise.resolve(normalized);
        lastPrepareAtMs = now;
        return runtime.prepare(normalized.value);
      }
      lastPrepareAtMs = now;
      return runtime.prepare(undefined);
    },

    start() {
      return runtime.start();
    },

    pause() {
      return runtime.pause();
    },

    resume() {
      return runtime.resume();
    },

    stop() {
      if (!canRunCommandInState(runtime.snapshot().state, 'stop')) {
        return runtime.stop();
      }
      cancelPendingUpdate();
      diagnostics.reset();
      return runtime.stop();
    },

    dispose() {
      cancelPendingUpdate();
      diagnostics.reset();
      unsubscribeStateGuard();
      return runtime.dispose().finally(() => {
        releaseInstanceSlot();
      });
    },

    updateParameters(input: unknown): Promise<Result<void, EngineError>> {
      if (!canRunCommandInState(runtime.snapshot().state, 'updateParameters')) {
        return Promise.resolve({ ok: false, error: { code: 'invalid-state' } });
      }
      // Синхронно нормализуем и валидируем вход до постановки в очередь / coalescing.
      const normalized = normalizeUntrustedRecord(input, '$');
      if (!normalized.ok) return Promise.resolve(normalized);
      const validated = validateSemanticParameters(normalized.value);
      if (!validated.ok) return Promise.resolve(validated);

      const minUpdateInterval = diagnostics.assessment().effectiveLimits.minUpdateIntervalMs;
      const now = options.clock.now();
      const elapsed = Number.isFinite(now) ? now - lastUpdateAtMs : Number.POSITIVE_INFINITY;
      const mustThrottle = minUpdateInterval > 0 && elapsed < minUpdateInterval;

      if (!updateInFlight && !mustThrottle && throttleTimerId === null) {
        return pumpUpdate(validated.value);
      }
      // Объединение (coalescing): предыдущий ожидающий запрос отменяется, остаётся последний.
      cancelPendingUpdate();
      return new Promise((resolve) => {
        pendingUpdate = { parameters: validated.value, resolve };
        scheduleFlushOrPump();
      });
    },

    handleHostInterruption(source?: 'host' | 'graphics' | 'audio') {
      runtime.handleHostInterruption(source);
    },

    reportFrameMetric(frameMs: number, dropped?: boolean): LoadAssessment {
      return diagnostics.recordFrame(frameMs, dropped);
    },

    reportAudioMetric(overBudget: boolean): LoadAssessment {
      return diagnostics.recordAudioBlock(overBudget);
    },

    diagnostics(): LoadAssessment {
      return diagnostics.assessment();
    },

    exportScene(): Result<string, EngineError> {
      const currentScene = runtime.snapshot().scene;
      if (!currentScene) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      return exportScene(currentScene);
    },

    snapshot(): EngineSnapshot {
      return runtime.snapshot();
    },

    subscribe(listener: (event: EngineEvent) => void) {
      if (typeof listener !== 'function') {
        return () => {};
      }
      return runtime.subscribe(listener);
    },
  });

  return { ok: true, value: engine };
}

export type { EngineError, EngineEvent, EngineSnapshot, EngineState, SessionSeconds };
