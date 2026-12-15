import {
  audioFrameToSessionSeconds,
  canRunCommandInState,
  invalidInput,
  readOwnFields,
} from '../../core/src/index.js';
import type {
  EngineError,
  EngineOperationName,
  EngineState,
  Result,
  SessionClock,
  SessionSeconds,
} from '../../core/src/index.js';
import { validateSemanticParameters } from '../../parameters/src/index.js';
import type { MutableParameters, SemanticParameters } from '../../parameters/src/index.js';
import type { ProfilePlan } from '../../profiles/src/index.js';
import { validateSemanticContext } from '../../scenes/src/index.js';
import type { SceneV1 } from '../../scenes/src/index.js';
import { wrapSessionGate } from './coordinator.js';
import type { SyncCoordinator } from './coordinator.js';
import { createEventBus } from './events.js';
import {
  GATE_PHASE,
  createSessionGate,
} from './gate.js';
import { createTransitionHistory } from './transitions.js';
import type {
  AdapterNotice,
  ArmAcknowledgement,
  EngineEvent,
  EngineSnapshot,
  OperationContext,
  OperationScope,
  OutputKind,
  PreparationCancellation,
  PreparedAudio,
  PreparedGraphics,
  PreparedOutput,
  RuntimeLifecycle,
  RuntimeOptions,
  SessionStart,
} from './types.js';

const DEFAULT_TIMEOUTS = Object.freeze({
  prepareMs: 5000,
  startupMs: 3000,
  pauseMs: 2000,
  updateMs: 2000,
  stopMs: 2000,
  disposeMs: 2000,
});

const DEFAULT_LEAD_FRAMES = 512;

interface CancellationController {
  readonly signal: PreparationCancellation;
  abort(): void;
}

function createCancellationController(): CancellationController {
  let aborted = false;
  const listeners = new Set<() => void>();
  return {
    signal: {
      get aborted() {
        return aborted;
      },
      onAbort(listener) {
        if (aborted) {
          try {
            listener();
          } catch {
            // Исключение слушателя отмены не ломает отмену остальных.
          }
          return () => {};
        }
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    abort() {
      if (aborted) return;
      aborted = true;
      const snapshot = [...listeners];
      listeners.clear();
      for (let i = 0; i < snapshot.length; i += 1) {
        try {
          snapshot[i]();
        } catch {
          // Изоляция ошибок отмены.
        }
      }
    },
  };
}

function validateSceneV1(input: unknown): Result<SceneV1, EngineError> {
  const header = readOwnFields(input, ['version'], '$', { allowExtra: true });
  if (!header.ok) return header;
  const { version } = header.value;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    return invalidInput('$.version', 'invalid-version');
  }
  if (version !== 1) {
    return { ok: false, error: { code: 'unsupported-version', path: '$.version', version } };
  }
  const fields = readOwnFields(input, ['version', 'seed', 'context'] as const, '$');
  if (!fields.ok) return fields;
  const { seed, context } = fields.value;
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
    return invalidInput('$.seed', 'out-of-range');
  }
  const validatedContext = validateSemanticContext(context);
  if (!validatedContext.ok) return validatedContext;
  return {
    ok: true,
    value: Object.freeze({
      version: 1,
      seed,
      context: validatedContext.value,
    }),
  };
}

function isMatchingScope(actual: OperationScope, expected: OperationScope): boolean {
  return actual.generation === expected.generation
    && actual.operationId === expected.operationId
    && actual.clockRevision === expected.clockRevision;
}

export function createRuntimeLifecycle(options: RuntimeOptions): RuntimeLifecycle {
  const { registry, graphics: graphicsBackend, audio: audioBackend, clock } = options;
  const baseTimeouts = {
    prepareMs: options.timeouts?.prepareMs ?? DEFAULT_TIMEOUTS.prepareMs,
    startupMs: options.timeouts?.startupMs ?? DEFAULT_TIMEOUTS.startupMs,
    pauseMs: options.timeouts?.pauseMs ?? DEFAULT_TIMEOUTS.pauseMs,
    updateMs: options.timeouts?.updateMs ?? DEFAULT_TIMEOUTS.updateMs,
    stopMs: options.timeouts?.stopMs ?? DEFAULT_TIMEOUTS.stopMs,
    disposeMs: options.timeouts?.disposeMs ?? DEFAULT_TIMEOUTS.disposeMs,
    atomicExtensionMs: options.timeouts?.atomicExtensionMs ?? 0,
    maxAtomicExtensions: options.timeouts?.maxAtomicExtensions ?? 0,
  };
  function readTimeout(key: keyof typeof DEFAULT_TIMEOUTS): number {
    const resolved = options.resolveTimeouts?.()?.[key];
    return typeof resolved === 'number' && Number.isFinite(resolved) && resolved > 0
      ? resolved
      : baseTimeouts[key];
  }
  function readAtomicExtensionMs(): number {
    const resolved = options.resolveTimeouts?.()?.atomicExtensionMs;
    const raw = typeof resolved === 'number' && Number.isFinite(resolved) && resolved >= 0
      ? resolved
      : baseTimeouts.atomicExtensionMs;
    return raw > 0 ? raw : 0;
  }
  function readMaxAtomicExtensions(): number {
    const resolved = options.resolveTimeouts?.()?.maxAtomicExtensions;
    const raw = typeof resolved === 'number' && Number.isInteger(resolved) && resolved >= 0
      ? resolved
      : baseTimeouts.maxAtomicExtensions;
    return raw > 0 ? raw : 0;
  }
  const timeouts = {
    get prepareMs() { return readTimeout('prepareMs'); },
    get startupMs() { return readTimeout('startupMs'); },
    get pauseMs() { return readTimeout('pauseMs'); },
    get updateMs() { return readTimeout('updateMs'); },
    get stopMs() { return readTimeout('stopMs'); },
    get disposeMs() { return readTimeout('disposeMs'); },
  };
  const leadFrames = options.leadFrames ?? DEFAULT_LEAD_FRAMES;
  const makeGate = options.createGate ?? createSessionGate;
  const history = createTransitionHistory(options.transitionHistoryCapacity);

  const bus = createEventBus<EngineEvent>({
    maxChainDepth: options.maxEventChainDepth,
    onListenerError: options.onListenerError,
    onRecursionLimit: options.onRecursionLimit,
  });

  let state: EngineState = 'idle';
  let position: SessionSeconds = 0;
  let scene: SceneV1 | null = null;
  let currentParameters: SemanticParameters | null = null;
  let activePlan: ProfilePlan | null = null;
  let preparedGraphics: PreparedGraphics | null = null;
  let preparedAudio: PreparedAudio | null = null;
  let activeCoordinator: SyncCoordinator | null = null;
  let activeClock: SessionClock | null = null;

  let generation = 0;
  let nextOperationId = 1;
  let nextClockRevision = 1;
  let nextUpdateSequence = 1;
  let lastScheduledAudioFrame = 0;
  let activeClockRevision: number | null = null;

  let activeOperationId: number | null = null;
  let activeCancellation: CancellationController | null = null;
  let disposePromise: Promise<Result<void, EngineError>> | null = null;

  function makeSnapshot(): EngineSnapshot {
    return Object.freeze({
      state,
      position,
      scene,
    });
  }

  function setState(nextState: EngineState): void {
    if (state === nextState) return;
    state = nextState;
    bus.emit({ type: 'state', snapshot: makeSnapshot() });
  }

  function emitError(error: EngineError): void {
    bus.emit({ type: 'error', error });
  }

  function createContext(
    opGeneration: number,
    clockRevision: number | null,
    budgetMs: number,
    cancellation: PreparationCancellation,
  ): OperationContext {
    return Object.freeze({
      scope: Object.freeze({
        generation: opGeneration,
        operationId: nextOperationId++,
        clockRevision,
      }),
      deadlineMilliseconds: clock.now() + budgetMs,
      cancellation,
    });
  }

  function raceWithBudget<T>(
    promise: Promise<T>,
    context: OperationContext,
    onTimeout: () => EngineError,
    onReject: () => EngineError,
    onLateSuccess?: (value: T) => void,
    atomicGrace?: { readonly onExtend?: (newDeadlineMs: number) => void },
  ): Promise<Result<T, EngineError>> {
    return new Promise((resolve) => {
      let settled = false;
      let effectiveDeadline = context.deadlineMilliseconds;
      let extensionsUsed = 0;
      const extensionMs = atomicGrace ? readAtomicExtensionMs() : 0;
      const maxExtensions = atomicGrace ? readMaxAtomicExtensions() : 0;
      let timerHandle = 0;

      const finish = (result: Result<T, EngineError>) => {
        if (settled) return;
        settled = true;
        clock.clearTimeout(timerHandle);
        unsubAbort();
        resolve(result);
      };

      const onTimer = () => {
        if (settled) return;
        if (!context.cancellation.aborted && extensionMs > 0 && extensionsUsed < maxExtensions) {
          extensionsUsed += 1;
          effectiveDeadline = clock.now() + extensionMs;
          // Сначала ставим следующий таймер, чтобы ошибка в пользовательском коллбеке не привела к deadlock.
          timerHandle = clock.setTimeout(onTimer, extensionMs);
          atomicGrace?.onExtend?.(effectiveDeadline);
          try {
            options.onAtomicBudgetExtended?.(extensionsUsed, extensionMs);
          } catch {
            // Изоляция ошибок внешнего наблюдателя продлений.
          }
          return;
        }
        finish({ ok: false, error: onTimeout() });
      };

      const remaining = Math.max(0, effectiveDeadline - clock.now());
      timerHandle = clock.setTimeout(onTimer, remaining);

      const unsubAbort = context.cancellation.onAbort(() => {
        finish({ ok: false, error: { code: 'cancelled' } });
      });

      if (context.cancellation.aborted) {
        finish({ ok: false, error: { code: 'cancelled' } });
        return;
      }

      promise.then(
        (value) => {
          // Учитываем доступное grace-окно на случай, если promise завершился ровно на границе
          // clock.now() === effectiveDeadline раньше срабатывания таймера продления.
          const maxPossibleDeadline = effectiveDeadline + Math.max(0, maxExtensions - extensionsUsed) * extensionMs;
          if (settled || context.cancellation.aborted || clock.now() >= maxPossibleDeadline) {
            if (!settled) {
              finish({
                ok: false,
                error: context.cancellation.aborted ? { code: 'cancelled' } : onTimeout(),
              });
            }
            onLateSuccess?.(value);
            return;
          }
          finish({ ok: true, value });
        },
        () => {
          // Позднее или штатное отклонение Promise перехватывается без unhandledRejection.
          if (!settled) {
            finish({ ok: false, error: onReject() });
          }
        },
      );
    });
  }

  function safeDisposeOutput(output: PreparedOutput<OutputKind> | null, opName: EngineOperationName, budgetMs: number): Promise<boolean> {
    if (!output) return Promise.resolve(true);
    const controller = createCancellationController();
    const ctx = createContext(generation, null, budgetMs, controller.signal);
    return raceWithBudget(
      output.dispose(ctx),
      ctx,
      () => ({ code: 'operation-timeout', operation: opName }),
      () => ({ code: 'subsystem-failed', subsystem: output.output, recoverable: false }),
    ).then((res) => res.ok);
  }

  async function releaseOutputs(opName: 'stop' | 'dispose', budgetMs: number): Promise<Result<void, EngineError>> {
    const g = preparedGraphics;
    const a = preparedAudio;
    preparedGraphics = null;
    preparedAudio = null;
    activePlan = null;
    activeClock = null;
    activeClockRevision = null;
    activeCoordinator = null;
    history.clear();

    const [gOk, aOk] = await Promise.all([
      safeDisposeOutput(g, opName, budgetMs),
      safeDisposeOutput(a, opName, budgetMs),
    ]);
    if (!gOk || !aOk) {
      return { ok: false, error: { code: 'operation-timeout', operation: opName } };
    }
    return { ok: true, value: undefined };
  }

  function updatePositionFromAnchor(): void {
    if (!preparedAudio || !activeClock) return;
    const anchorResult = preparedAudio.anchor();
    if (!anchorResult.ok) return;
    const { frame, sampleRate } = anchorResult.value;
    if (sampleRate > 0 && frame >= activeClock.anchorFrame) {
      position = activeClock.anchorPosition + (frame - activeClock.anchorFrame) / sampleRate;
    }
  }

  function handleNotice(notice: AdapterNotice<OutputKind>): void {
    if (state === 'disposed' || state === 'stopping' || state === 'stopped') return;
    if (notice.scope.generation !== generation) return;
    if (notice.scope.clockRevision !== null && (activeClockRevision === null || notice.scope.clockRevision !== activeClockRevision)) {
      return;
    }
    if (notice.type === 'parameters-recorded') {
      history.acknowledgeConsumed(notice.output, notice.sequence);
      return;
    }

    if (notice.type === 'interruption') {
      if (state === 'running' || state === 'paused') {
        if (state === 'running') updatePositionFromAnchor();
        if (activeCoordinator) activeCoordinator.close();
        preparedAudio?.silence();
        activeCoordinator = null;
        activeClockRevision = null;
        bus.emit({ type: 'interruption', source: notice.output });
        setState('interrupted');
      }
      return;
    }

    if (notice.type === 'error') {
      if (state === 'running') updatePositionFromAnchor();
      if (activeCoordinator) activeCoordinator.close();
      preparedAudio?.silence();
      activeCoordinator = null;
      activeClockRevision = null;
      emitError(notice.error);
      const recoverable = notice.error.code === 'subsystem-failed' ? notice.error.recoverable : true;
      setState(recoverable && (state === 'running' || state === 'paused') ? 'interrupted' : 'failed');
    }
  }

  async function launchSession(targetState: 'start' | 'resume'): Promise<Result<void, EngineError>> {
    const requiredCommand = targetState;
    if (!canRunCommandInState(state, requiredCommand) || activeOperationId !== null) {
      return { ok: false, error: { code: 'invalid-state' } };
    }
    if (!preparedGraphics || !preparedAudio || !activePlan || !currentParameters) {
      return { ok: false, error: { code: 'invalid-state' } };
    }

    const opGeneration = generation;
    const myOpId = nextOperationId++;
    const clockRevision = nextClockRevision++;
    const controller = createCancellationController();
    activeCancellation = controller;
    activeOperationId = myOpId;

    const gate = makeGate();
    if (!gate) {
      activeOperationId = null;
      activeCancellation = null;
      const err: EngineError = { code: 'unsupported-device', reason: 'shared-memory-unavailable' };
      emitError(err);
      return { ok: false, error: err };
    }
    const coordinator = wrapSessionGate(gate);
    activeCoordinator = coordinator;
    activeClockRevision = clockRevision;
    nextUpdateSequence = 1;
    lastScheduledAudioFrame = 0;

    const abortLaunch = () => {
      coordinator.close();
      if (activeCoordinator === coordinator) {
        activeCoordinator = null;
        activeClockRevision = null;
        activeClock = null;
      }
    };

    let deadlineAt = clock.now() + timeouts.startupMs;
    const makeStepContext = (): OperationContext => Object.freeze({
      scope: Object.freeze({
        generation: opGeneration,
        operationId: nextOperationId++,
        clockRevision,
      }),
      deadlineMilliseconds: deadlineAt,
      cancellation: controller.signal,
    });

    try {
      // 1. Активация аудио и получение опорного аудиокадра.
      const activateCtx = makeStepContext();
      const activated = await raceWithBudget(
        preparedAudio.activate(activateCtx),
        activateCtx,
        () => ({ code: 'startup-timeout' }),
        () => ({ code: 'subsystem-failed', subsystem: 'audio', recoverable: true }),
      );
      if (!activated.ok) {
        abortLaunch();
        return activated;
      }
      if (!activated.value.ok) {
        abortLaunch();
        return activated.value;
      }
      if (opGeneration !== generation) {
        abortLaunch();
        return { ok: false, error: { code: 'cancelled' } };
      }

      const anchorRes = preparedAudio.anchor();
      if (!anchorRes.ok) {
        abortLaunch();
        return anchorRes;
      }
      const { frame: anchorFrame, sampleRate } = anchorRes.value;
      const firstAudioFrame = anchorFrame + leadFrames;
      lastScheduledAudioFrame = firstAudioFrame;
      const sessionClock: SessionClock = Object.freeze({
        revision: clockRevision,
        anchorFrame: firstAudioFrame,
        anchorPosition: position,
        sampleRate,
      });
      activeClock = sessionClock;

      const sessionStart: SessionStart = Object.freeze({
        clock: sessionClock,
        profile: activePlan,
        firstAudioFrame,
        initialParameters: currentParameters,
        gate,
      });

      // 2. Параллельное arm обоих выходов с проверкой ACK.
      const audioArmCtx = makeStepContext();
      const graphicsArmCtx = makeStepContext();
      const extendStartDeadline = (newDeadlineMs: number) => {
        if (newDeadlineMs > deadlineAt) deadlineAt = newDeadlineMs;
      };
      const [audioAckRes, graphicsAckRes] = await Promise.all([
        raceWithBudget(
          preparedAudio.arm(sessionStart, audioArmCtx),
          audioArmCtx,
          () => ({ code: 'startup-timeout' }),
          () => ({ code: 'subsystem-failed', subsystem: 'audio', recoverable: true }),
          undefined,
          { onExtend: extendStartDeadline },
        ),
        raceWithBudget(
          preparedGraphics.arm(sessionStart, graphicsArmCtx),
          graphicsArmCtx,
          () => ({ code: 'startup-timeout' }),
          () => ({ code: 'subsystem-failed', subsystem: 'graphics', recoverable: true }),
          undefined,
          { onExtend: extendStartDeadline },
        ),
      ]);

      const validateAck = <O extends OutputKind>(
        res: Result<Result<ArmAcknowledgement<O>, EngineError>, EngineError>,
        expectedOutput: O,
        expectedScope: OperationScope,
      ): EngineError | null => {
        if (!res.ok) return res.error;
        if (!res.value.ok) return res.value.error;
        const ack = res.value.value;
        if (ack.output !== expectedOutput || !isMatchingScope(ack.scope, expectedScope) || ack.firstAudioFrame !== firstAudioFrame) {
          return { code: 'startup-timeout' };
        }
        return null;
      };

      const audioErr = validateAck(audioAckRes, 'audio', audioArmCtx.scope);
      const graphicsErr = validateAck(graphicsAckRes, 'graphics', graphicsArmCtx.scope);
      if (audioErr || graphicsErr || opGeneration !== generation || clock.now() >= deadlineAt) {
        abortLaunch();
        const failure = opGeneration !== generation
          ? { code: 'cancelled' as const }
          : (audioErr ?? graphicsErr ?? { code: 'startup-timeout' as const });
        return { ok: false, error: failure };
      }

      // 3. Атомарная авторизация общей ячейки (pending -> authorized).
      if (!coordinator.authorize()) {
        abortLaunch();
        return { ok: false, error: { code: 'cancelled' } };
      }

      // 4. Ожидание решения AudioWorklet на целевом кадре (authorized -> started или cancelled/interrupted).
      const decisionCtx = makeStepContext();
      if (options.awaitStartDecision) {
        const decisionRes = await raceWithBudget(
          options.awaitStartDecision(gate, decisionCtx),
          decisionCtx,
          () => ({ code: 'startup-timeout' }),
          () => ({ code: 'subsystem-failed', subsystem: 'audio', recoverable: true }),
          undefined,
          { onExtend: extendStartDeadline },
        );
        if (!decisionRes.ok) {
          abortLaunch();
          return decisionRes;
        }
      } else {
        coordinator.start();
      }

      const finalPhase = coordinator.read().phase;
      if (opGeneration !== generation || finalPhase !== GATE_PHASE.started) {
        abortLaunch();
        return { ok: false, error: { code: 'cancelled' } };
      }

      if (currentParameters) {
        const snapshotAtResume = {} as MutableParameters;
        const resumedParams = history.sampleAt(position, snapshotAtResume)
          ? Object.freeze(snapshotAtResume)
          : currentParameters;
        currentParameters = resumedParams;
        history.initialize(resumedParams, position);
      }
      setState('running');
      return { ok: true, value: undefined };
    } finally {
      if (activeCancellation === controller) activeCancellation = null;
      if (activeOperationId === myOpId) activeOperationId = null;
    }
  }

  return {
    async prepare(input?: unknown): Promise<Result<void, EngineError>> {
      if (!canRunCommandInState(state, 'prepare') || activeOperationId !== null) {
        return { ok: false, error: { code: 'invalid-state' } };
      }

      let validatedScene: SceneV1;
      if (input === undefined && scene !== null && (state === 'stopped' || state === 'failed')) {
        validatedScene = scene;
      } else {
        const checked = validateSceneV1(input);
        if (!checked.ok) return checked;
        validatedScene = checked.value;
      }

      const planResult = registry.plan(validatedScene);
      if (!planResult.ok) return planResult;

      // Проверка доступности общей памяти до выделения ресурсов выходов.
      const probeGate = makeGate();
      if (!probeGate) {
        return { ok: false, error: { code: 'unsupported-device', reason: 'shared-memory-unavailable' } };
      }

      const opGeneration = generation;
      const myOpId = nextOperationId++;
      const controller = createCancellationController();
      activeCancellation = controller;
      activeOperationId = myOpId;
      setState('preparing');

      const graphicsCtx = createContext(opGeneration, null, timeouts.prepareMs, controller.signal);
      const audioCtx = createContext(opGeneration, null, timeouts.prepareMs, controller.signal);

      const disposedOutputs = new WeakSet<PreparedOutput<OutputKind>>();
      const disposeOnce = (out: PreparedOutput<OutputKind> | null): Promise<boolean> => {
        if (!out || disposedOutputs.has(out)) return Promise.resolve(true);
        disposedOutputs.add(out);
        return safeDisposeOutput(out, 'dispose', timeouts.disposeMs);
      };

      const gPromise = graphicsBackend.prepare(planResult.value.graphics, graphicsCtx, handleNotice).then((res) => {
        if (res.ok && opGeneration === generation) preparedGraphics = res.value;
        return res;
      });
      const aPromise = audioBackend.prepare(planResult.value.audio, audioCtx, handleNotice).then((res) => {
        if (res.ok && opGeneration === generation) preparedAudio = res.value;
        return res;
      });

      try {
        const [gRes, aRes] = await Promise.all([
          raceWithBudget(
            gPromise,
            graphicsCtx,
            () => ({ code: 'operation-timeout', operation: 'prepare' }),
            () => ({ code: 'subsystem-failed', subsystem: 'graphics', recoverable: true }),
            (lateVal) => { if (lateVal.ok) void disposeOnce(lateVal.value); },
          ),
          raceWithBudget(
            aPromise,
            audioCtx,
            () => ({ code: 'operation-timeout', operation: 'prepare' }),
            () => ({ code: 'subsystem-failed', subsystem: 'audio', recoverable: true }),
            (lateVal) => { if (lateVal.ok) void disposeOnce(lateVal.value); },
          ),
        ]);

        const gOut = gRes.ok && gRes.value.ok ? gRes.value.value : null;
        const aOut = aRes.ok && aRes.value.ok ? aRes.value.value : null;

        if (opGeneration !== generation || !gOut || !aOut) {
          if (opGeneration === generation) {
            preparedGraphics = null;
            preparedAudio = null;
          }
          await Promise.all([disposeOnce(gOut), disposeOnce(aOut)]);
          if (opGeneration === generation && state === 'preparing') {
            setState('failed');
          }
          if (opGeneration !== generation) {
            return { ok: false, error: { code: 'cancelled' } };
          }
          const err = !gRes.ok ? gRes.error : (!gRes.value.ok ? gRes.value.error : (!aRes.ok ? aRes.error : (aRes.value.ok ? { code: 'cancelled' as const } : aRes.value.error)));
          emitError(err);
          return { ok: false, error: err };
        }

        scene = validatedScene;
        currentParameters = validatedScene.context.parameters;
        activePlan = planResult.value;
        preparedGraphics = gOut;
        preparedAudio = aOut;
        position = 0;
        history.initialize(validatedScene.context.parameters, 0);
        setState('ready');
        return { ok: true, value: undefined };
      } finally {
        if (activeCancellation === controller) activeCancellation = null;
        if (activeOperationId === myOpId) activeOperationId = null;
      }
    },

    start() {
      return launchSession('start');
    },

    resume() {
      return launchSession('resume');
    },

    async pause(): Promise<Result<void, EngineError>> {
      if (!canRunCommandInState(state, 'pause') || activeOperationId !== null) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      if (!preparedGraphics || !preparedAudio) {
        return { ok: false, error: { code: 'invalid-state' } };
      }

      const opGeneration = generation;
      const myOpId = nextOperationId++;
      const controller = createCancellationController();
      activeCancellation = controller;
      activeOperationId = myOpId;

      try {
        updatePositionFromAnchor();
        if (activeCoordinator) activeCoordinator.close();
        preparedAudio.silence();
        activeCoordinator = null;
        activeClockRevision = null;

        const gCtx = createContext(opGeneration, null, timeouts.pauseMs, controller.signal);
        const aCtx = createContext(opGeneration, null, timeouts.pauseMs, controller.signal);
        const [gRes, aRes] = await Promise.all([
          raceWithBudget(
            preparedGraphics.pause(position, gCtx),
            gCtx,
            () => ({ code: 'operation-timeout', operation: 'pause' }),
            () => ({ code: 'subsystem-failed', subsystem: 'graphics', recoverable: true }),
          ),
          raceWithBudget(
            preparedAudio.pause(position, aCtx),
            aCtx,
            () => ({ code: 'operation-timeout', operation: 'pause' }),
            () => ({ code: 'subsystem-failed', subsystem: 'audio', recoverable: true }),
          ),
        ]);
        if (opGeneration !== generation) {
          return { ok: false, error: { code: 'cancelled' } };
        }
        if (!gRes.ok) return gRes;
        if (!gRes.value.ok) return gRes.value;
        if (!aRes.ok) return aRes;
        if (!aRes.value.ok) return aRes.value;

        setState('paused');
        return { ok: true, value: undefined };
      } finally {
        if (activeCancellation === controller) activeCancellation = null;
        if (activeOperationId === myOpId) activeOperationId = null;
      }
    },

    async updateParameters(parameters: SemanticParameters): Promise<Result<void, EngineError>> {
      if (!canRunCommandInState(state, 'updateParameters') || activeOperationId !== null) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      const checked = validateSemanticParameters(parameters);
      if (!checked.ok) return checked;
      if (!preparedGraphics || !preparedAudio || !currentParameters) {
        return { ok: false, error: { code: 'invalid-state' } };
      }

      // В ready или paused обновление фиксирует проверенную копию без запуска выходов.
      if (state === 'ready' || state === 'paused') {
        currentParameters = checked.value;
        history.initialize(checked.value, position);
        return { ok: true, value: undefined };
      }
      const coordinator = activeCoordinator;
      if (!coordinator) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      if (history.size() >= history.capacity) {
        return { ok: false, error: { code: 'capacity-exceeded' } };
      }
      if (nextUpdateSequence > coordinator.maxSequence) {
        return { ok: false, error: { code: 'capacity-exceeded' } };
      }

      const opGeneration = generation;
      const myOpId = nextOperationId++;
      const clockRev = activeClockRevision;
      const controller = createCancellationController();
      activeCancellation = controller;
      activeOperationId = myOpId;

      const sequence = nextUpdateSequence++;
      const staged = coordinator.stageCandidate(sequence);
      if (!staged.ok) {
        activeCancellation = null;
        activeOperationId = null;
        return staged;
      }

      try {
        updatePositionFromAnchor();
        const anchorRes = preparedAudio.anchor();
        if (!anchorRes.ok) {
          coordinator.cancelCandidate(sequence);
          return anchorRes;
        }
        // Гарантируем строгую монотонность целевого аудиокадра даже при двух вызовах в одном 128-сэмпловом кванте.
        const firstAudioFrame = Math.max(anchorRes.value.frame + leadFrames, lastScheduledAudioFrame + 1);
        lastScheduledAudioFrame = firstAudioFrame;
        const targetAt = activeClock
          ? audioFrameToSessionSeconds(activeClock, firstAudioFrame)
          : position;
        const fromAtTarget = {} as MutableParameters;
        const transitionFrom = history.sampleAt(targetAt, fromAtTarget)
          ? Object.freeze(fromAtTarget)
          : currentParameters;
        const transition = Object.freeze({
          at: targetAt,
          duration: 0.7,
          from: transitionFrom,
          to: checked.value,
        });
        const update = Object.freeze({
          sequence,
          firstAudioFrame,
          transition,
        });

        const gCtx = createContext(opGeneration, clockRev, timeouts.updateMs, controller.signal);
        const aCtx = createContext(opGeneration, clockRev, timeouts.updateMs, controller.signal);
        const [gRes, aRes] = await Promise.all([
          raceWithBudget(
            preparedGraphics.stageParameters(update, gCtx),
            gCtx,
            () => ({ code: 'update-timeout' }),
            () => ({ code: 'subsystem-failed', subsystem: 'graphics', recoverable: true }),
            undefined,
            {},
          ),
          raceWithBudget(
            preparedAudio.stageParameters(update, aCtx),
            aCtx,
            () => ({ code: 'update-timeout' }),
            () => ({ code: 'subsystem-failed', subsystem: 'audio', recoverable: true }),
            undefined,
            {},
          ),
        ]);

        if (opGeneration !== generation) {
          coordinator.cancelCandidate(sequence);
          return { ok: false, error: { code: 'cancelled' } };
        }
        if (!gRes.ok || !gRes.value.ok || !aRes.ok || !aRes.value.ok) {
          coordinator.cancelCandidate(sequence);
          if (!gRes.ok) return gRes;
          if (!gRes.value.ok) return gRes.value;
          if (!aRes.ok) return aRes;
          return aRes.value.ok ? { ok: false, error: { code: 'update-timeout' } } : aRes.value;
        }

        const gAck = gRes.value.value;
        const aAck = aRes.value.value;
        if (
          gAck.output !== 'graphics' || !isMatchingScope(gAck.scope, gCtx.scope)
          || gAck.sequence !== sequence || gAck.firstAudioFrame !== firstAudioFrame
          || aAck.output !== 'audio' || !isMatchingScope(aAck.scope, aCtx.scope)
          || aAck.sequence !== sequence || aAck.firstAudioFrame !== firstAudioFrame
        ) {
          coordinator.cancelCandidate(sequence);
          return { ok: false, error: { code: 'update-timeout' } };
        }

        if (!coordinator.authorizeCandidate(sequence)) {
          coordinator.cancelCandidate(sequence);
          return { ok: false, error: { code: 'cancelled' } };
        }

        const decisionCtx = createContext(opGeneration, clockRev, timeouts.updateMs, controller.signal);
        let decisionError: EngineError | null = null;
        if (options.awaitUpdateDecision) {
          const decisionRes = await raceWithBudget(
            options.awaitUpdateDecision(coordinator, sequence, decisionCtx),
            decisionCtx,
            () => ({ code: 'update-timeout' }),
            () => ({ code: 'subsystem-failed', subsystem: 'audio', recoverable: true }),
            undefined,
            {},
          );
          if (!decisionRes.ok) {
            coordinator.cancelCandidate(sequence);
            decisionError = decisionRes.error;
          }
        } else {
          coordinator.applyCandidate(sequence);
        }

        const gateState = coordinator.read();
        if (opGeneration !== generation) {
          coordinator.cancelCandidate(sequence);
          return { ok: false, error: { code: 'cancelled' } };
        }
        // Если AudioWorklet успел атомарно применить кандидата до отмены/таймаута,
        // синхронизируем историю с фактическим состоянием звука.
        if (gateState.applied !== sequence) {
          coordinator.cancelCandidate(sequence);
          return { ok: false, error: decisionError ?? { code: 'cancelled' } };
        }

        const recorded = history.recordApplied(sequence, transition);
        if (!recorded.ok) return recorded;
        currentParameters = checked.value;
        return { ok: true, value: undefined };
      } finally {
        if (activeCancellation === controller) activeCancellation = null;
        if (activeOperationId === myOpId) activeOperationId = null;
      }
    },

    async stop(): Promise<Result<void, EngineError>> {
      if (!canRunCommandInState(state, 'stop')) {
        return { ok: false, error: { code: 'invalid-state' } };
      }
      // Прямой путь вне очереди: синхронно до первого await отзываем поколение и закрываем ячейку.
      generation += 1;
      if (activeCoordinator) activeCoordinator.close();
      preparedAudio?.silence();
      activeCancellation?.abort();
      activeCancellation = null;
      activeOperationId = null;
      setState('stopping');

      const released = await releaseOutputs('stop', timeouts.stopMs);
      position = 0;
      if (!released.ok) {
        emitError(released.error);
        if (state === 'stopping') setState('failed');
        return released;
      }
      if (state === 'stopping') setState('stopped');
      return { ok: true, value: undefined };
    },

    dispose(): Promise<Result<void, EngineError>> {
      if (state === 'disposed') {
        return Promise.resolve({ ok: true, value: undefined });
      }
      if (disposePromise) {
        return disposePromise;
      }

      // Прямой путь вне очереди: синхронно закрываем поколение, ячейку и отменяем всё.
      generation += 1;
      if (activeCoordinator) activeCoordinator.close();
      preparedAudio?.silence();
      activeCancellation?.abort();
      activeCancellation = null;
      activeOperationId = null;

      disposePromise = (async () => {
        const released = await releaseOutputs('dispose', timeouts.disposeMs);
        position = 0;
        scene = null;
        currentParameters = null;
        if (!released.ok) {
          emitError(released.error);
        }
        setState('disposed');
        bus.clear();
        return released;
      })();

      return disposePromise;
    },

    handleHostInterruption(source: 'host' | 'graphics' | 'audio' = 'host'): void {
      if (state !== 'running' && state !== 'paused') return;
      if (state === 'running') updatePositionFromAnchor();
      if (activeCoordinator) activeCoordinator.close();
      preparedAudio?.silence();
      activeCoordinator = null;
      activeClockRevision = null;
      bus.emit({ type: 'interruption', source });
      setState('interrupted');
    },

    sampleParametersAt(sessionSeconds: SessionSeconds): SemanticParameters | null {
      const out = {} as MutableParameters;
      if (!history.sampleAt(sessionSeconds, out)) return null;
      return Object.freeze(out);
    },

    transitionHistorySize(): number {
      return history.size();
    },

    snapshot(): EngineSnapshot {
      return makeSnapshot();
    },

    subscribe(listener) {
      if (state === 'disposed') return () => {};
      return bus.subscribe(listener);
    },
  };
}
