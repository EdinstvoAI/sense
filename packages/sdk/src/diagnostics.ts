import type { RuntimeTimeouts } from '../../runtime/src/index.js';
import { SDK_LIMITS } from './limits.js';

export type QualityLevel = 'low' | 'high';
export type QualityPreference = 'adaptive' | 'low' | 'high';
export type LoadStatus = 'nominal' | 'degraded' | 'overloaded';

export interface EffectiveOperationalLimits {
  readonly minPrepareIntervalMs: number;
  readonly minUpdateIntervalMs: number;
  readonly operationTimeoutScale: number;
  readonly timeouts: Readonly<Required<RuntimeTimeouts>>;
}

export interface LoadAssessment {
  readonly status: LoadStatus;
  readonly suggestedQuality: QualityLevel;
  /** Падение FPS само по себе не доказывает перегрев устройства. */
  readonly thermalInference: 'unsupported';
  readonly averageFrameMs: number;
  readonly droppedFrames: number;
  readonly audioOverBudgetCount: number;
  /** Операционные лимиты и временные бюджеты, адаптированные под текущую нагрузку. */
  readonly effectiveLimits: EffectiveOperationalLimits;
}

export interface LoadDiagnosticsOptions {
  readonly targetFrameMs?: number;
  readonly degradeAfterFrames?: number;
  readonly recoverAfterFrames?: number;
  readonly windowSize?: number;
  readonly qualityPreference?: QualityPreference;
  readonly baseMinPrepareIntervalMs?: number;
  readonly baseTimeouts?: RuntimeTimeouts;
}

export interface LoadDiagnostics {
  recordFrame(frameMs: number, dropped?: boolean): LoadAssessment;
  recordAudioBlock(overBudget: boolean): LoadAssessment;
  assessment(): LoadAssessment;
  reset(): void;
}

const MAX_WINDOW_SIZE = 600;
const MAX_FRAME_MS = 60_000;

const DEFAULT_BASE_TIMEOUTS: Readonly<Required<RuntimeTimeouts>> = Object.freeze({
  prepareMs: 5000,
  startupMs: 3000,
  pauseMs: 2000,
  updateMs: 500,
  stopMs: 2000,
  disposeMs: 2000,
  atomicExtensionMs: 500,
  maxAtomicExtensions: 1,
});

const MAX_ADAPTIVE_TIMEOUTS: Readonly<Required<RuntimeTimeouts>> = Object.freeze({
  prepareMs: 15_000,
  startupMs: 8_000,
  pauseMs: 5_000,
  updateMs: 1_500,
  stopMs: 2_000,
  disposeMs: 2_000,
  atomicExtensionMs: 500,
  maxAtomicExtensions: 2,
});

/**
 * Таблица адаптации операционных лимитов и временных бюджетов атомарных операций по нагрузке:
 * - Базовый шаг атомарной операции = 500 мс (0.5 с); при раннем завершении ячейка и таймер
 *   освобождаются немедленно.
 * - Если за 500 мс операция ещё не завершена, выдаётся продление +500 мс (1 раз в nominal/degraded,
 *   до 2 раз в overloaded), чтобы атомарные ячейки SessionGate / SyncCoordinator не отменялись вхолостую.
 * - Бюджеты stop и dispose остаются фиксированными для предсказуемой остановки.
 */
const LOAD_PROFILES: Readonly<Record<LoadStatus, {
  readonly prepareIntervalScale: number;
  readonly minUpdateIntervalMs: number;
  readonly timeoutScale: number;
  readonly maxAtomicExtensions: number;
}>> = Object.freeze({
  nominal: Object.freeze({ prepareIntervalScale: 1, minUpdateIntervalMs: 0, timeoutScale: 1, maxAtomicExtensions: 1 }),
  degraded: Object.freeze({ prepareIntervalScale: 2, minUpdateIntervalMs: 50, timeoutScale: 1.5, maxAtomicExtensions: 1 }),
  overloaded: Object.freeze({ prepareIntervalScale: 4, minUpdateIntervalMs: 120, timeoutScale: 2, maxAtomicExtensions: 2 }),
});

function pickPositiveTimeout(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Косвенная диагностика устойчивой нагрузки с гистерезисом адаптации качества
 * и динамическим расчётом операционных лимитов.
 * Не интерпретирует снижение FPS как доказательство перегрева.
 */
export function createLoadDiagnostics(options: LoadDiagnosticsOptions = {}): LoadDiagnostics {
  const targetFrameMs =
    typeof options.targetFrameMs === 'number' && Number.isFinite(options.targetFrameMs) && options.targetFrameMs > 0
      ? Math.min(options.targetFrameMs, MAX_FRAME_MS)
      : 20;
  const degradeAfterFrames =
    typeof options.degradeAfterFrames === 'number' && Number.isInteger(options.degradeAfterFrames) && options.degradeAfterFrames >= 1
      ? options.degradeAfterFrames
      : 6;
  const recoverAfterFrames =
    typeof options.recoverAfterFrames === 'number' && Number.isInteger(options.recoverAfterFrames) && options.recoverAfterFrames >= 1
      ? options.recoverAfterFrames
      : 24;
  const windowSize =
    typeof options.windowSize === 'number' && Number.isInteger(options.windowSize) && options.windowSize >= 1
      ? Math.min(options.windowSize, MAX_WINDOW_SIZE)
      : 30;
  const qualityPreference: QualityPreference =
    options.qualityPreference === 'low' || options.qualityPreference === 'high'
      ? options.qualityPreference
      : 'adaptive';
  const baseMinPrepareIntervalMs =
    typeof options.baseMinPrepareIntervalMs === 'number'
    && Number.isFinite(options.baseMinPrepareIntervalMs)
    && options.baseMinPrepareIntervalMs >= 0
      ? options.baseMinPrepareIntervalMs
      : SDK_LIMITS.minPrepareIntervalMs;
  const explicitAtomicExtensionMs =
    typeof options.baseTimeouts?.atomicExtensionMs === 'number'
    && Number.isFinite(options.baseTimeouts.atomicExtensionMs)
    && options.baseTimeouts.atomicExtensionMs >= 0
      ? Math.min(options.baseTimeouts.atomicExtensionMs, MAX_ADAPTIVE_TIMEOUTS.atomicExtensionMs)
      : DEFAULT_BASE_TIMEOUTS.atomicExtensionMs;
  const explicitMaxAtomicExtensions =
    typeof options.baseTimeouts?.maxAtomicExtensions === 'number'
    && Number.isInteger(options.baseTimeouts.maxAtomicExtensions)
    && options.baseTimeouts.maxAtomicExtensions >= 0
      ? Math.min(options.baseTimeouts.maxAtomicExtensions, MAX_ADAPTIVE_TIMEOUTS.maxAtomicExtensions)
      : undefined;

  const baseTimeouts: Readonly<Required<RuntimeTimeouts>> = Object.freeze({
    prepareMs: pickPositiveTimeout(options.baseTimeouts?.prepareMs, DEFAULT_BASE_TIMEOUTS.prepareMs),
    startupMs: pickPositiveTimeout(options.baseTimeouts?.startupMs, DEFAULT_BASE_TIMEOUTS.startupMs),
    pauseMs: pickPositiveTimeout(options.baseTimeouts?.pauseMs, DEFAULT_BASE_TIMEOUTS.pauseMs),
    updateMs: pickPositiveTimeout(options.baseTimeouts?.updateMs, DEFAULT_BASE_TIMEOUTS.updateMs),
    stopMs: pickPositiveTimeout(options.baseTimeouts?.stopMs, DEFAULT_BASE_TIMEOUTS.stopMs),
    disposeMs: pickPositiveTimeout(options.baseTimeouts?.disposeMs, DEFAULT_BASE_TIMEOUTS.disposeMs),
    atomicExtensionMs: explicitAtomicExtensionMs,
    maxAtomicExtensions: explicitMaxAtomicExtensions ?? DEFAULT_BASE_TIMEOUTS.maxAtomicExtensions,
  });

  const samples: number[] = [];
  let droppedFrames = 0;
  let audioOverBudgetCount = 0;
  let consecutiveAudioOverBudget = 0;
  let consecutiveHeavy = 0;
  let consecutiveHealthy = 0;
  let adaptiveQuality: QualityLevel = 'high';
  let status: LoadStatus = 'nominal';

  function buildEffectiveLimits(): EffectiveOperationalLimits {
    const profile = LOAD_PROFILES[status];
    const scale = profile.timeoutScale;
    // Если хост явно передал maxAtomicExtensions (в том числе 0), не превышаем этот предел.
    const effectiveMaxExtensions = explicitMaxAtomicExtensions !== undefined
      ? Math.min(explicitMaxAtomicExtensions, profile.maxAtomicExtensions)
      : profile.maxAtomicExtensions;
    const timeouts: Readonly<Required<RuntimeTimeouts>> = Object.freeze({
      prepareMs: Math.min(Math.round(baseTimeouts.prepareMs * scale), Math.max(baseTimeouts.prepareMs, MAX_ADAPTIVE_TIMEOUTS.prepareMs)),
      startupMs: Math.min(Math.round(baseTimeouts.startupMs * scale), Math.max(baseTimeouts.startupMs, MAX_ADAPTIVE_TIMEOUTS.startupMs)),
      pauseMs: Math.min(Math.round(baseTimeouts.pauseMs * scale), Math.max(baseTimeouts.pauseMs, MAX_ADAPTIVE_TIMEOUTS.pauseMs)),
      updateMs: baseTimeouts.updateMs,
      stopMs: baseTimeouts.stopMs,
      disposeMs: baseTimeouts.disposeMs,
      atomicExtensionMs: baseTimeouts.atomicExtensionMs,
      maxAtomicExtensions: effectiveMaxExtensions,
    });
    return Object.freeze({
      minPrepareIntervalMs: Math.round(baseMinPrepareIntervalMs * profile.prepareIntervalScale),
      minUpdateIntervalMs: profile.minUpdateIntervalMs,
      operationTimeoutScale: scale,
      timeouts,
    });
  }

  function buildAssessment(): LoadAssessment {
    let total = 0;
    for (let i = 0; i < samples.length; i += 1) {
      total += samples[i];
    }
    const averageFrameMs = samples.length > 0 ? total / samples.length : 0;
    const suggestedQuality: QualityLevel =
      qualityPreference === 'adaptive' ? adaptiveQuality : qualityPreference;
    return Object.freeze({
      status,
      suggestedQuality,
      thermalInference: 'unsupported',
      averageFrameMs,
      droppedFrames,
      audioOverBudgetCount,
      effectiveLimits: buildEffectiveLimits(),
    });
  }

  return {
    recordFrame(frameMs: number, dropped = false): LoadAssessment {
      const safeMs = Number.isFinite(frameMs) && frameMs >= 0
        ? Math.min(frameMs, MAX_FRAME_MS)
        : Math.min(targetFrameMs * 2, MAX_FRAME_MS);
      const isDropped = dropped === true;
      samples.push(safeMs);
      if (samples.length > windowSize) {
        samples.shift();
      }
      if (isDropped) droppedFrames += 1;

      const heavy = isDropped || safeMs > targetFrameMs;
      if (heavy) {
        consecutiveHeavy += 1;
        consecutiveHealthy = 0;
        if (consecutiveHeavy >= degradeAfterFrames) {
          adaptiveQuality = 'low';
          status = safeMs > targetFrameMs * 1.5 || isDropped ? 'overloaded' : 'degraded';
        } else if (consecutiveHeavy >= Math.max(2, Math.floor(degradeAfterFrames / 2))) {
          status = 'degraded';
        }
      } else {
        consecutiveHealthy += 1;
        consecutiveHeavy = 0;
        if (consecutiveHealthy >= recoverAfterFrames) {
          adaptiveQuality = 'high';
          status = 'nominal';
          consecutiveAudioOverBudget = 0;
        }
      }
      return buildAssessment();
    },

    recordAudioBlock(overBudget: boolean): LoadAssessment {
      if (overBudget === true) {
        audioOverBudgetCount += 1;
        consecutiveAudioOverBudget += 1;
        consecutiveHealthy = 0;
        if (consecutiveAudioOverBudget >= 3) {
          adaptiveQuality = 'low';
          status = 'overloaded';
        } else {
          status = 'degraded';
        }
      } else {
        consecutiveAudioOverBudget = 0;
      }
      return buildAssessment();
    },

    assessment: buildAssessment,

    reset(): void {
      samples.length = 0;
      droppedFrames = 0;
      audioOverBudgetCount = 0;
      consecutiveAudioOverBudget = 0;
      consecutiveHeavy = 0;
      consecutiveHealthy = 0;
      adaptiveQuality = 'high';
      status = 'nominal';
    },
  };
}
