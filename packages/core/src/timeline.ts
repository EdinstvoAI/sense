import type { SessionClock, SessionSeconds } from './lifecycle.js';

export type AudioTimestampSource = 'output-timestamp' | 'current-time';

export interface OutputTimestampSample {
  /** Источник аудиовремени: 'output-timestamp' (уже учитывает outputLatency) или fallback 'current-time'. */
  readonly source?: AudioTimestampSource;
  /** Позиция аудиоконтекста в секундах (из getOutputTimestamp().contextTime или audioContext.currentTime). */
  readonly contextTime: number;
  /** Отметка монотонных часов хоста в мс, соответствующая contextTime. */
  readonly performanceTimeMs: number;
  /** Текущее время монотонных часов хоста в момент кадра (performance.now()). */
  readonly nowMs: number;
  /** Опорное время аудиоконтекста (в секундах), соответствующее clock.anchorFrame. */
  readonly anchorContextTime: number;
  /** Задержка физического вывода аудио в секундах (вычитается только в fallback-режиме 'current-time'). */
  readonly outputLatencySec?: number;
}

export interface DriftThresholds {
  /** Целевой предел рассогласования (по умолчанию 16.67 мс — один кадр при 60 fps). */
  readonly targetMaxDriftMs: number;
  /** Критический предел рассогласования, требующий диагностики/коррекции (по умолчанию 40 мс). */
  readonly criticalDriftMs: number;
}

export const DEFAULT_DRIFT_THRESHOLDS: DriftThresholds = Object.freeze({
  targetMaxDriftMs: 16.67,
  criticalDriftMs: 40,
});

/**
 * Вычисляет координату сессии из номера аудиокадра и опорных часов ревизии.
 * Не зависит от FPS, не накапливает deltaTime и строго монотонна внутри ревизии.
 */
export function audioFrameToSessionSeconds(clock: SessionClock, audioFrame: number): SessionSeconds {
  if (!Number.isFinite(audioFrame) || !Number.isFinite(clock.sampleRate) || clock.sampleRate <= 0) {
    return clock.anchorPosition;
  }
  const deltaFrames = audioFrame - clock.anchorFrame;
  if (deltaFrames <= 0) return clock.anchorPosition;
  return clock.anchorPosition + deltaFrames / clock.sampleRate;
}

/**
 * Вычисляет номер аудиокадра, соответствующий заданной позиции сессии внутри ревизии.
 */
export function sessionSecondsToAudioFrame(clock: SessionClock, position: SessionSeconds): number {
  if (!Number.isFinite(position) || !Number.isFinite(clock.sampleRate) || clock.sampleRate <= 0) {
    return clock.anchorFrame;
  }
  const deltaSec = position - clock.anchorPosition;
  if (deltaSec <= 0) return clock.anchorFrame;
  return clock.anchorFrame + Math.round(deltaSec * clock.sampleRate);
}

/**
 * Проверяет, инициализирован ли getOutputTimestamp() браузера.
 * В Safari/Chrome сразу после resume() возвращается { contextTime: 0, performanceTime: 0 } —
 * такой снимок нельзя использовать для экстраполяции, иначе графика прыгнет вперёд.
 */
export function isOutputTimestampValid(sample: OutputTimestampSample): boolean {
  if (
    !Number.isFinite(sample.contextTime)
    || !Number.isFinite(sample.performanceTimeMs)
    || !Number.isFinite(sample.nowMs)
    || !Number.isFinite(sample.anchorContextTime)
  ) {
    return false;
  }
  if ((sample.source ?? 'output-timestamp') === 'output-timestamp') {
    return sample.performanceTimeMs > 0 && sample.contextTime > 0;
  }
  return sample.performanceTimeMs >= 0 && sample.contextTime >= 0;
}

/**
 * Вычисляет позицию сессии для графического кадра на основе getOutputTimestamp()
 * (или fallback currentTime с компенсацией outputLatency) и монотонных часов хоста.
 * Исключает двойную компенсацию задержки, скачок при неинициализированном timestamp (0, 0)
 * и откаты ниже lastPosition внутри ревизии (включая скачок outputLatency при смене устройства/Bluetooth).
 */
export function presentationSessionSeconds(
  clock: SessionClock,
  sample: OutputTimestampSample,
  lastPosition: SessionSeconds = clock.anchorPosition,
): SessionSeconds {
  const floorPos = Math.max(clock.anchorPosition, Number.isFinite(lastPosition) ? lastPosition : clock.anchorPosition);
  if (!isOutputTimestampValid(sample)) {
    return floorPos;
  }
  const {
    source = 'output-timestamp',
    contextTime,
    performanceTimeMs,
    nowMs,
    anchorContextTime,
    outputLatencySec = 0,
  } = sample;
  // getOutputTimestamp().contextTime уже отражает физический выход; outputLatency вычитается только для currentTime (кламп [0, 1] с).
  const latencyCompensation = source === 'current-time' && Number.isFinite(outputLatencySec) && outputLatencySec > 0
    ? Math.min(1, outputLatencySec)
    : 0;
  // Ограничиваем экстраполяцию между timestamp и текущим кадром (макс. 250 мс) против скачков при пробуждении вкладки.
  const clampedExtrapolationSec = Math.max(-0.05, Math.min(0.25, (nowMs - performanceTimeMs) / 1000));
  const estimatedAudioSec = contextTime + clampedExtrapolationSec - latencyCompensation;
  const sessionSec = clock.anchorPosition + (estimatedAudioSec - anchorContextTime);
  return sessionSec > floorPos ? sessionSec : floorPos;
}

/**
 * Измеряет абсолютное рассогласование между аудио и графикой в миллисекундах.
 */
export function measureSyncDriftMs(audioPosition: SessionSeconds, graphicsPosition: SessionSeconds): number {
  if (!Number.isFinite(audioPosition) || !Number.isFinite(graphicsPosition)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.abs(audioPosition - graphicsPosition) * 1000;
}
