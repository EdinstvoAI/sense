export type QualityLevel = 'low' | 'high';
export type LoadStatus = 'nominal' | 'degraded' | 'overloaded';

export interface LoadAssessment {
  readonly status: LoadStatus;
  readonly suggestedQuality: QualityLevel;
  /** Падение FPS само по себе не доказывает перегрев устройства. */
  readonly thermalInference: 'unsupported';
  readonly averageFrameMs: number;
  readonly droppedFrames: number;
  readonly audioOverBudgetCount: number;
}

export interface LoadDiagnosticsOptions {
  readonly targetFrameMs?: number;
  readonly degradeAfterFrames?: number;
  readonly recoverAfterFrames?: number;
  readonly windowSize?: number;
}

export interface LoadDiagnostics {
  recordFrame(frameMs: number, dropped?: boolean): LoadAssessment;
  recordAudioBlock(overBudget: boolean): LoadAssessment;
  assessment(): LoadAssessment;
  reset(): void;
}

const MAX_WINDOW_SIZE = 600;
const MAX_FRAME_MS = 60_000;

/**
 * Косвенная диагностика устойчивой нагрузки с гистерезисом адаптации качества.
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

  const samples: number[] = [];
  let droppedFrames = 0;
  let audioOverBudgetCount = 0;
  let consecutiveAudioOverBudget = 0;
  let consecutiveHeavy = 0;
  let consecutiveHealthy = 0;
  let suggestedQuality: QualityLevel = 'high';
  let status: LoadStatus = 'nominal';

  function buildAssessment(): LoadAssessment {
    let total = 0;
    for (let i = 0; i < samples.length; i += 1) {
      total += samples[i];
    }
    const averageFrameMs = samples.length > 0 ? total / samples.length : 0;
    return Object.freeze({
      status,
      suggestedQuality,
      thermalInference: 'unsupported',
      averageFrameMs,
      droppedFrames,
      audioOverBudgetCount,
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
          suggestedQuality = 'low';
          status = safeMs > targetFrameMs * 1.5 || isDropped ? 'overloaded' : 'degraded';
        } else if (consecutiveHeavy >= Math.max(2, Math.floor(degradeAfterFrames / 2))) {
          status = 'degraded';
        }
      } else {
        consecutiveHealthy += 1;
        consecutiveHeavy = 0;
        if (consecutiveHealthy >= recoverAfterFrames) {
          suggestedQuality = 'high';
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
          suggestedQuality = 'low';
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
      suggestedQuality = 'high';
      status = 'nominal';
    },
  };
}
