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

/**
 * Косвенная диагностика устойчивой нагрузки с гистерезисом адаптации качества.
 * Не интерпретирует снижение FPS как доказательство перегрева.
 */
export function createLoadDiagnostics(options: LoadDiagnosticsOptions = {}): LoadDiagnostics {
  const targetFrameMs =
    typeof options.targetFrameMs === 'number' && Number.isFinite(options.targetFrameMs) && options.targetFrameMs > 0
      ? options.targetFrameMs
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
      ? options.windowSize
      : 30;

  const samples: number[] = [];
  let sumMs = 0;
  let droppedFrames = 0;
  let audioOverBudgetCount = 0;
  let consecutiveAudioOverBudget = 0;
  let consecutiveHeavy = 0;
  let consecutiveHealthy = 0;
  let suggestedQuality: QualityLevel = 'high';
  let status: LoadStatus = 'nominal';

  function buildAssessment(): LoadAssessment {
    const averageFrameMs = samples.length > 0 ? sumMs / samples.length : 0;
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
      const safeMs = Number.isFinite(frameMs) && frameMs >= 0 ? frameMs : targetFrameMs * 2;
      samples.push(safeMs);
      sumMs += safeMs;
      if (samples.length > windowSize) {
        sumMs -= samples.shift() as number;
      }
      if (dropped) droppedFrames += 1;

      const heavy = dropped || safeMs > targetFrameMs;
      if (heavy) {
        consecutiveHeavy += 1;
        consecutiveHealthy = 0;
        if (consecutiveHeavy >= degradeAfterFrames) {
          suggestedQuality = 'low';
          status = safeMs > targetFrameMs * 1.5 || dropped ? 'overloaded' : 'degraded';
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
      if (overBudget) {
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
      sumMs = 0;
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
