import type { EngineError, EngineState, Result, SessionClock, SessionSeconds } from '../../core/src/index.js';
import type { SemanticParameters } from '../../parameters/src/index.js';
import type { ProfilePlan, ProfileRegistry } from '../../profiles/src/index.js';
import type { SceneV1 } from '../../scenes/src/index.js';
import type { SessionGate } from './gate.js';
import type { SyncCoordinator } from './coordinator.js';

export type OutputKind = 'audio' | 'graphics';

export interface ParameterTransition {
  readonly at: SessionSeconds;
  readonly duration: SessionSeconds;
  readonly from: SemanticParameters;
  readonly to: SemanticParameters;
}

export interface OperationScope {
  readonly generation: number;
  readonly operationId: number;
  readonly clockRevision: number | null;
}

export interface PreparationCancellation {
  readonly aborted: boolean;
  onAbort(listener: () => void): () => void;
}

export interface OperationContext {
  readonly scope: OperationScope;
  readonly deadlineMilliseconds: number;
  readonly cancellation: PreparationCancellation;
}

export interface OutputMessage<Output extends OutputKind> {
  readonly output: Output;
  readonly scope: OperationScope;
}

export type AdapterNotice<Output extends OutputKind> = OutputMessage<Output> & (
  | { readonly type: 'error'; readonly error: EngineError }
  | { readonly type: 'interruption' }
  | { readonly type: 'parameters-recorded'; readonly sequence: number }
);

export interface ParameterUpdate {
  readonly sequence: number;
  readonly firstAudioFrame: number;
  readonly transition: ParameterTransition;
}

export interface ParameterAcknowledgement<Output extends OutputKind> extends OutputMessage<Output> {
  readonly sequence: number;
  readonly firstAudioFrame: number;
}

export interface SessionStart {
  readonly clock: SessionClock;
  readonly profile: ProfilePlan;
  readonly firstAudioFrame: number;
  readonly initialParameters: SemanticParameters;
  readonly gate: SessionGate;
}

export interface ArmAcknowledgement<Output extends OutputKind> extends OutputMessage<Output> {
  readonly firstAudioFrame: number;
}

export interface PreparedOutput<Output extends OutputKind> {
  readonly output: Output;
  arm(start: SessionStart, context: OperationContext): Promise<Result<ArmAcknowledgement<Output>, EngineError>>;
  stageParameters(update: ParameterUpdate, context: OperationContext):
    Promise<Result<ParameterAcknowledgement<Output>, EngineError>>;
  pause(at: SessionSeconds, context: OperationContext): Promise<Result<void, EngineError>>;
  dispose(context: OperationContext): Promise<void>;
}

export interface PreparedGraphics extends PreparedOutput<'graphics'> {
  draw(at: SessionSeconds): Result<void, EngineError>;
}

export interface AudioFrameAnchor {
  readonly frame: number;
  readonly sampleRate: number;
  readonly monotonicMilliseconds: number;
}

export interface PreparedAudio extends PreparedOutput<'audio'> {
  activate(context: OperationContext): Promise<Result<void, EngineError>>;
  anchor(): Result<AudioFrameAnchor, EngineError>;
  silence(): void;
}

export interface OutputBackend<Plan, Output extends PreparedOutput<OutputKind>> {
  prepare(plan: Plan, context: OperationContext, report: (notice: AdapterNotice<Output['output']>) => void):
    Promise<Result<Output, EngineError>>;
}

export type GraphicsBackend = OutputBackend<ProfilePlan['graphics'], PreparedGraphics>;
export type AudioBackend = OutputBackend<ProfilePlan['audio'], PreparedAudio>;

export interface EngineSnapshot {
  readonly state: EngineState;
  readonly position: SessionSeconds;
  readonly scene: SceneV1 | null;
}

export type EngineEvent =
  | { readonly type: 'state'; readonly snapshot: EngineSnapshot }
  | { readonly type: 'error'; readonly error: EngineError }
  | { readonly type: 'quality'; readonly level: 'low' | 'high' }
  | { readonly type: 'interruption'; readonly source: 'graphics' | 'audio' | 'host' };

export interface RuntimeClock {
  now(): number;
  setTimeout(callback: () => void, delayMilliseconds: number): number;
  clearTimeout(handle: number): void;
}

export interface RuntimeTimeouts {
  readonly prepareMs?: number;
  readonly startupMs?: number;
  readonly pauseMs?: number;
  readonly updateMs?: number;
  readonly stopMs?: number;
  readonly disposeMs?: number;
  /** Шаг продления (grace extension) для незавершённой атомарной операции (например, 500 мс). */
  readonly atomicExtensionMs?: number;
  /** Максимальное число продлений атомарной операции (0 — без продлений). */
  readonly maxAtomicExtensions?: number;
}

export interface RuntimeOptions {
  readonly registry: ProfileRegistry;
  readonly graphics: GraphicsBackend;
  readonly audio: AudioBackend;
  readonly clock: RuntimeClock;
  readonly timeouts?: RuntimeTimeouts;
  /** Динамический резолвер временных бюджетов операций (например, подстраиваемый под нагрузку). */
  readonly resolveTimeouts?: () => RuntimeTimeouts;
  /** Уведомление о продлении бюджета незавершённой атомарной операции. */
  readonly onAtomicBudgetExtended?: (extensionCount: number, addedMs: number) => void;
  readonly leadFrames?: number;
  readonly transitionHistoryCapacity?: number;
  readonly maxEventChainDepth?: number;
  readonly onListenerError?: (error: unknown) => void;
  readonly onRecursionLimit?: (limit: number) => void;
  readonly createGate?: () => SessionGate | null;
  readonly awaitStartDecision?: (gate: SessionGate, context: OperationContext) => Promise<void>;
  readonly awaitUpdateDecision?: (coordinator: SyncCoordinator, sequence: number, context: OperationContext) => Promise<void>;
}

export interface RuntimeLifecycle {
  prepare(input?: unknown): Promise<Result<void, EngineError>>;
  start(): Promise<Result<void, EngineError>>;
  pause(): Promise<Result<void, EngineError>>;
  resume(): Promise<Result<void, EngineError>>;
  stop(): Promise<Result<void, EngineError>>;
  dispose(): Promise<Result<void, EngineError>>;
  updateParameters(parameters: SemanticParameters): Promise<Result<void, EngineError>>;
  handleHostInterruption(source?: 'host' | 'graphics' | 'audio'): void;
  sampleParametersAt(sessionSeconds: SessionSeconds): SemanticParameters | null;
  transitionHistorySize(): number;
  snapshot(): EngineSnapshot;
  subscribe(listener: (event: EngineEvent) => void): () => void;
}
