export type {
  AudioBackendOptions,
} from './backend.js';
export {
  createAudioBackend,
} from './backend.js';

export type {
  FilterMode,
  NoiseBank,
  Oscillator,
  OscillatorWaveform,
  ParamSmoother,
  SeededNoiseRng,
  SpatialDelay,
  StateVariableFilter,
} from './dsp.js';
export {
  createNoiseBank,
  createOscillator,
  createParamSmoother,
  createSeededNoiseRng,
  createSpatialDelay,
  createStateVariableFilter,
  writeInterpolatedParameters,
} from './dsp.js';

export type {
  SafetyLimiter,
  SafetyLimiterStats,
} from './limiter.js';
export {
  createSafetyLimiter,
} from './limiter.js';

export type {
  AudioInstrumentProfile,
  SenseAudioProcessor,
  TrustedAudioProgramSpec,
} from './processor.js';
export {
  AUDIO_INSTRUMENT_PROFILES,
  AUDIO_WORKLET_PROCESSOR_NAME,
  AUDIO_WORKLET_PROCESSOR_SOURCE,
  FOUNDATION_AUDIO_PROGRAM_ID,
  TRUSTED_AUDIO_PROGRAMS,
  createSenseAudioProcessor,
  isAudioInstrumentId,
  isTrustedAudioProgram,
} from './processor.js';

export type {
  AudioQualityController,
  AudioQualityControllerOptions,
} from './quality.js';
export {
  createAudioQualityController,
} from './quality.js';

export type {
  AudioContextLike,
  AudioContextStateLike,
  AudioInstrumentId,
  AudioQualityProfile,
  AudioQualityTier,
  AudioTelemetry,
  AudioWorkletNodeLike,
  AudioWorkletPortLike,
  ManagedAudioBackend,
} from './types.js';
export {
  AUDIO_INSTRUMENT_IDS,
  AUDIO_LIMITS,
} from './types.js';
