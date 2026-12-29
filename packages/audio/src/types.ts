import type {
  AdapterNotice,
  ArmAcknowledgement,
  AudioBackend,
  AudioFrameAnchor,
  EngineError,
  OperationContext,
  OperationScope,
  ParameterAcknowledgement,
  ParameterTransition,
  ParameterUpdate,
  PreparedAudio,
  ProfilePlan,
  Result,
  SemanticParameters,
  SessionSeconds,
  SessionStart,
} from '../../runtime/src/index.js';

export type {
  AdapterNotice,
  ArmAcknowledgement,
  AudioBackend,
  AudioFrameAnchor,
  EngineError,
  OperationContext,
  OperationScope,
  ParameterAcknowledgement,
  ParameterTransition,
  ParameterUpdate,
  PreparedAudio,
  ProfilePlan,
  Result,
  SemanticParameters,
  SessionSeconds,
  SessionStart,
};

export type AudioQualityTier = 'high' | 'medium' | 'low';

export const AUDIO_INSTRUMENT_IDS = Object.freeze([
  'felt-piano',
  'singing-bowl',
  'kalimba-water',
  'warm-strings',
  'rain-wind',
] as const);

export type AudioInstrumentId = typeof AUDIO_INSTRUMENT_IDS[number];

export type AudioContextStateLike = 'suspended' | 'running' | 'closed' | 'interrupted';

/**
 * Нейтральный структурный интерфейс аудиоконтекста (Web Audio API AudioContext
 * или детерминированный mock/offline-контекст без привязки к lib.dom).
 */
export interface AudioContextLike {
  readonly sampleRate: number;
  readonly currentTime: number;
  readonly state: AudioContextStateLike;
  readonly baseLatency?: number;
  readonly outputLatency?: number;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  addWorkletModule?(sourceOrUrl: string): Promise<void>;
  createWorkletNode?(processorName: string): AudioWorkletNodeLike;
}

export interface AudioWorkletPortLike {
  postMessage(message: unknown): void;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
}

export interface AudioWorkletNodeLike {
  readonly port: AudioWorkletPortLike;
  connectToDestination(): void;
  disconnect(): void;
}

export interface AudioQualityProfile {
  readonly tier: AudioQualityTier;
  readonly maxOscillators: number;
  readonly maxNoiseLayers: number;
  readonly enableSpatial: boolean;
  readonly complexityBudget: number;
}

export interface AudioTelemetry {
  readonly sampleRate: number;
  readonly contextState: AudioContextStateLike | 'unavailable';
  readonly qualityTier: AudioQualityTier;
  readonly instrument: AudioInstrumentId;
  readonly renderedFrames: number;
  readonly renderedBlocks: number;
  readonly peakAmplitude: number;
  readonly limiterEngagements: number;
  readonly failSafeMuted: boolean;
  readonly faultCount: number;
  readonly interruptions: number;
  readonly recoveries: number;
  readonly lastBlockMs: number;
  readonly activeNodes: number;
}

export interface ManagedAudioBackend extends AudioBackend {
  telemetry(): AudioTelemetry;
  setInstrument(instrument: AudioInstrumentId): Result<void, EngineError>;
  handleInterruption(): void;
  handleResume(): Promise<Result<void, EngineError>>;
  renderQuantumForTest?(
    outL: Float32Array,
    outR: Float32Array,
    atSessionSeconds: SessionSeconds,
  ): Result<void, EngineError>;
}

/**
 * Жёсткие ресурсные и safety-лимиты звуковой подсистемы.
 * Примечание: программный лимитер ограничивает цифровой сигнал до -1 dBFS,
 * но не гарантирует физическое звуковое давление (SPL) на аппаратном уровне всех устройств.
 */
export const AUDIO_LIMITS = Object.freeze({
  blockFrames: 128,
  minSampleRate: 8000,
  maxSampleRate: 192000,
  maxOscillators: 6,
  maxNoiseLayers: 3,
  maxFilterStages: 4,
  maxFilterQ: 8.0,
  minFilterHz: 20,
  maxFilterNyquistRatio: 0.42,
  maxFeedbackGain: 0.72,
  maxMasterGain: 0.85,
  limiterCeiling: 0.891, // ≈ -1.0 dBFS
  maxSlewPerSample: 0.12,
  minRampSeconds: 0.015,
  maxDelaySeconds: 0.45,
  maxSessionSeconds: 1800,
  maxValidSampleMagnitude: 16.0,
  quantumBudgetRatio: 0.6,
} as const);
