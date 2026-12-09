export interface EventBusOptions {
  readonly maxChainDepth?: number;
  readonly onListenerError?: (error: unknown) => void;
  readonly onRecursionLimit?: (limit: number) => void;
}

export interface EventBus<Event> {
  subscribe(listener: (event: Event) => void): () => void;
  emit(event: Event): boolean;
  clear(): void;
  readonly listenerCount: number;
}

export const DEFAULT_MAX_EVENT_CHAIN_DEPTH = 32;

interface Subscription<Event> {
  readonly listener: (event: Event) => void;
  active: boolean;
}

/**
 * Шина событий с гарантированным FIFO-порядком, изоляцией исключений подписчиков,
 * безопасным повторным входом (re-entrancy) и ограничением глубины цепочки событий.
 */
export function createEventBus<Event>(options: EventBusOptions = {}): EventBus<Event> {
  const maxChainDepth = options.maxChainDepth ?? DEFAULT_MAX_EVENT_CHAIN_DEPTH;
  const subscriptions: Subscription<Event>[] = [];
  const queue: Event[] = [];
  let draining = false;
  let chainEventsDispatched = 0;

  function drain(): void {
    draining = true;
    try {
      while (queue.length > 0) {
        if (chainEventsDispatched >= maxChainDepth) {
          queue.length = 0;
          options.onRecursionLimit?.(maxChainDepth);
          break;
        }
        const event = queue.shift() as Event;
        chainEventsDispatched += 1;
        // Снимок текущих подписок: новые подписки внутри callback не получат уже текущее событие.
        const snapshot = subscriptions.slice();
        for (let i = 0; i < snapshot.length; i += 1) {
          const sub = snapshot[i];
          if (!sub.active) continue;
          try {
            sub.listener(event);
          } catch (error) {
            options.onListenerError?.(error);
          }
        }
      }
    } finally {
      draining = false;
      chainEventsDispatched = 0;
    }
  }

  return {
    get listenerCount() {
      return subscriptions.length;
    },
    subscribe(listener) {
      const sub: Subscription<Event> = { listener, active: true };
      subscriptions.push(sub);
      return () => {
        if (!sub.active) return;
        sub.active = false;
        const index = subscriptions.indexOf(sub);
        if (index !== -1) subscriptions.splice(index, 1);
      };
    },
    emit(event) {
      if (draining && chainEventsDispatched + queue.length >= maxChainDepth) {
        options.onRecursionLimit?.(maxChainDepth);
        return false;
      }
      queue.push(event);
      if (!draining) {
        drain();
      }
      return true;
    },
    clear() {
      for (let i = 0; i < subscriptions.length; i += 1) {
        subscriptions[i].active = false;
      }
      subscriptions.length = 0;
      queue.length = 0;
    },
  };
}
