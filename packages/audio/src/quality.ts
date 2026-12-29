import { AUDIO_LIMITS } from './types.js';
import type { AudioQualityProfile, AudioQualityTier } from './types.js';

const QUALITY_PROFILES: Readonly<Record<AudioQualityTier, AudioQualityProfile>> = Object.freeze({
  high: Object.freeze({
    tier: 'high',
    maxOscillators: AUDIO_LIMITS.maxOscillators,
    maxNoiseLayers: AUDIO_LIMITS.maxNoiseLayers,
    enableSpatial: true,
    complexityBudget: 2,
  }),
  medium: Object.freeze({
    tier: 'medium',
    maxOscillators: 4,
    maxNoiseLayers: 2,
    enableSpatial: true,
    complexityBudget: 1,
  }),
  low: Object.freeze({
    tier: 'low',
    maxOscillators: 2,
    maxNoiseLayers: 1,
    enableSpatial: false,
    complexityBudget: 0,
  }),
});

export interface AudioQualityControllerOptions {
  readonly sampleRate: number;
  readonly initialTier?: AudioQualityTier;
  readonly degradeAfterBlocks?: number;
  readonly recoverAfterBlocks?: number;
}

export interface AudioQualityController {
  profile(): AudioQualityProfile;
  recordBlockDuration(durationMs: number): AudioQualityTier;
  reset(): void;
}

/**
 * Контроллер адаптивной сложности DSP с гистерезисом.
 * Снижает число осцилляторов/шумов/пространственных слоёв при превышении 60% бюджета кванта (128 сэмплов)
 * и плавно возвращает качество при стабильном запасе.
 */
export function createAudioQualityController(
  options: AudioQualityControllerOptions,
): AudioQualityController {
  const sr = Math.max(AUDIO_LIMITS.minSampleRate, options.sampleRate);
  const quantumMs = (AUDIO_LIMITS.blockFrames / sr) * 1000;
  const degradeThresholdMs = quantumMs * AUDIO_LIMITS.quantumBudgetRatio;
  const recoverThresholdMs = quantumMs * (AUDIO_LIMITS.quantumBudgetRatio * 0.45);
  const degradeAfter = Math.max(1, options.degradeAfterBlocks ?? 4);
  const recoverAfter = Math.max(1, options.recoverAfterBlocks ?? 24);
  const startTier: AudioQualityTier = options.initialTier ?? 'high';

  let tier: AudioQualityTier = startTier;
  let slowStreak = 0;
  let fastStreak = 0;

  return {
    profile(): AudioQualityProfile {
      return QUALITY_PROFILES[tier];
    },

    recordBlockDuration(durationMs: number): AudioQualityTier {
      if (!Number.isFinite(durationMs) || durationMs < 0) return tier;
      if (durationMs > degradeThresholdMs) {
        slowStreak += 1;
        fastStreak = 0;
        if (slowStreak >= degradeAfter) {
          if (tier === 'high') tier = 'medium';
          else if (tier === 'medium') tier = 'low';
          slowStreak = 0;
        }
      } else if (durationMs < recoverThresholdMs) {
        fastStreak += 1;
        slowStreak = 0;
        if (fastStreak >= recoverAfter) {
          if (tier === 'low') tier = 'medium';
          else if (tier === 'medium') tier = 'high';
          fastStreak = 0;
        }
      } else {
        slowStreak = 0;
        fastStreak = 0;
      }
      return tier;
    },

    reset(): void {
      tier = startTier;
      slowStreak = 0;
      fastStreak = 0;
    },
  };
}
