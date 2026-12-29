import { AUDIO_LIMITS } from './types.js';

export interface SafetyLimiterStats {
  readonly peakAmplitude: number;
  readonly limiterEngagements: number;
  readonly failSafeMuted: boolean;
  readonly faultCount: number;
}

export interface SafetyLimiter {
  /**
   * Обрабатывает стереоблок in-place: DC-blocker, проверка NaN/Infinity/перегрузки,
   * fail-safe mute, мягкий пик-лимитер (ceiling = -1 dBFS) и ограничение скорости изменения (slew guard).
   * Возвращает false, если в блоке обнаружен критический дефект сигнала и сработал fail-safe mute.
   */
  processBlock(outL: Float32Array, outR: Float32Array, numFrames: number, targetMasterGain?: number): boolean;
  triggerFailSafeMute(): void;
  recoverFromFailSafe(): void;
  stats(): SafetyLimiterStats;
  reset(): void;
}

/**
 * Безопасный выходной каскад (Safety Limiter + Fail-Safe Mute + DC Blocker).
 * Примечание: ограничивает цифровой сигнал до AUDIO_LIMITS.limiterCeiling (-1 dBFS),
 * но не гарантирует физическое звуковое давление (SPL) на аппаратном уровне всех устройств.
 */
export function createSafetyLimiter(sampleRate: number): SafetyLimiter {
  const sr = Math.max(AUDIO_LIMITS.minSampleRate, sampleRate);
  const dcR = 1 - (2 * Math.PI * 20) / sr;
  const releaseCoeff = Math.exp(-1 / (sr * 0.08));
  const gainRampCoeff = Math.exp(-1 / (sr * AUDIO_LIMITS.minRampSeconds));
  const failSafeFadeStep = 1 / Math.max(1, Math.round(sr * AUDIO_LIMITS.minRampSeconds));

  let prevInL = 0;
  let prevOutL = 0;
  let prevInR = 0;
  let prevOutR = 0;

  let env = 0;
  let smoothedMaster = 0;
  let failSafeMuted = false;
  let failSafeGain = 1;
  let lastSampleL = 0;
  let lastSampleR = 0;

  let peakAmplitude = 0;
  let limiterEngagements = 0;
  let faultCount = 0;

  return {
    processBlock(
      outL: Float32Array,
      outR: Float32Array,
      numFrames: number,
      targetMasterGain = AUDIO_LIMITS.maxMasterGain,
    ): boolean {
      const safeFrames = Math.max(0, Math.min(numFrames, outL.length, outR.length));
      const safeTargetMaster = Number.isFinite(targetMasterGain)
        ? Math.max(0, Math.min(targetMasterGain, AUDIO_LIMITS.maxMasterGain))
        : 0;
      const ceiling = AUDIO_LIMITS.limiterCeiling;
      const maxMag = AUDIO_LIMITS.maxValidSampleMagnitude;
      const maxSlew = AUDIO_LIMITS.maxSlewPerSample;
      let clean = true;

      for (let i = 0; i < safeFrames; i += 1) {
        let l = outL[i];
        let r = outR[i];

        // Критическая проверка на NaN / Infinity / аномальный всплеск.
        if (
          !Number.isFinite(l) ||
          !Number.isFinite(r) ||
          Math.abs(l) > maxMag ||
          Math.abs(r) > maxMag
        ) {
          clean = false;
          faultCount += 1;
          failSafeMuted = true;
          l = 0;
          r = 0;
        }

        // Плавное сглаживание master-гейна (защита от резких скачков громкости).
        smoothedMaster = smoothedMaster * gainRampCoeff + safeTargetMaster * (1 - gainRampCoeff);

        // Fail-safe огибающая: плавно уводит сигнал в тишину, либо плавно восстанавливает после recoverFromFailSafe.
        if (failSafeMuted) {
          failSafeGain = Math.max(0, failSafeGain - failSafeFadeStep);
        } else if (failSafeGain < 1) {
          failSafeGain = Math.min(1, failSafeGain + failSafeFadeStep * 0.5);
        }

        // Если критическая ошибка произошла на текущем сэмпле — обнуляем мгновенно (тишина важнее хрипа).
        if (!clean && l === 0 && r === 0) {
          prevInL = 0; prevOutL = 0;
          prevInR = 0; prevOutR = 0;
          lastSampleL *= 0.5;
          lastSampleR *= 0.5;
          outL[i] = lastSampleL;
          outR[i] = lastSampleR;
          continue;
        }

        // DC-blocker (20 Hz HPF).
        const dcL = l - prevInL + dcR * prevOutL;
        prevInL = l;
        prevOutL = dcL;

        const dcRVal = r - prevInR + dcR * prevOutR;
        prevInR = r;
        prevOutR = dcRVal;

        const g = smoothedMaster * failSafeGain;
        let sL = dcL * g;
        let sR = dcRVal * g;

        // Огибающая пик-лимитера с мягким насыщением (tanh knee) и жёстким потолком ceiling.
        const absPeak = Math.max(Math.abs(sL), Math.abs(sR));
        if (absPeak > env) {
          env = absPeak;
        } else {
          env = env * releaseCoeff + absPeak * (1 - releaseCoeff);
        }

        if (env > ceiling) {
          const reduction = ceiling / env;
          sL *= reduction;
          sR *= reduction;
          limiterEngagements += 1;
        }

        // Страховочный мягкий клиппер на уровне ceiling.
        if (sL > ceiling) sL = ceiling;
        else if (sL < -ceiling) sL = -ceiling;
        if (sR > ceiling) sR = ceiling;
        else if (sR < -ceiling) sR = -ceiling;

        // Ограничение скорости изменения (slew-rate guard) против резких щелчков.
        const dL = sL - lastSampleL;
        if (dL > maxSlew) sL = lastSampleL + maxSlew;
        else if (dL < -maxSlew) sL = lastSampleL - maxSlew;

        const dR = sR - lastSampleR;
        if (dR > maxSlew) sR = lastSampleR + maxSlew;
        else if (dR < -maxSlew) sR = lastSampleR - maxSlew;

        lastSampleL = sL;
        lastSampleR = sR;

        const outPeak = Math.max(Math.abs(sL), Math.abs(sR));
        if (outPeak > peakAmplitude) peakAmplitude = outPeak;

        outL[i] = sL;
        outR[i] = sR;
      }

      return clean;
    },

    triggerFailSafeMute(): void {
      failSafeMuted = true;
    },

    recoverFromFailSafe(): void {
      failSafeMuted = false;
    },

    stats(): SafetyLimiterStats {
      return Object.freeze({
        peakAmplitude,
        limiterEngagements,
        failSafeMuted,
        faultCount,
      });
    },

    reset(): void {
      prevInL = 0; prevOutL = 0;
      prevInR = 0; prevOutR = 0;
      env = 0;
      smoothedMaster = 0;
      failSafeMuted = false;
      failSafeGain = 1;
      lastSampleL = 0;
      lastSampleR = 0;
      peakAmplitude = 0;
      limiterEngagements = 0;
      faultCount = 0;
    },
  };
}
