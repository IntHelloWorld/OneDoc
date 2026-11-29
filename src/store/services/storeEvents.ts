/**
 * Typed Inversion-of-Control (IoC) event bus breaking the historical
 * `src/store/ <-> src/lib/agent/` circular dependency.
 *
 * Store slices emit lifecycle events without importing Agent modules;
 * `src/lib/agent/index.ts` (`bindAgentStoreLifecycle`) subscribes at startup.
 */

export interface StoreEventMap {
  "workspace:loaded": {
    workspacePath: string;
    onError?: (err: unknown) => void;
  };
  "document:switched": { docKey: string | null };
}

export type StoreEventName = keyof StoreEventMap;
export type StoreEventListener<K extends StoreEventName> = (
  payload: StoreEventMap[K]
) => void;

const listeners: {
  [K in StoreEventName]: Set<StoreEventListener<K>>;
} = {
  "workspace:loaded": new Set(),
  "document:switched": new Set(),
};

export const storeEvents = {
  on<K extends StoreEventName>(
    event: K,
    listener: StoreEventListener<K>
  ): () => void {
    const bucket = listeners[event];
    bucket.add(listener);
    return () => {
      bucket.delete(listener);
    };
  },

  emit<K extends StoreEventName>(event: K, payload: StoreEventMap[K]): void {
    for (const listener of [...listeners[event]]) {
      listener(payload);
    }
  },

  clear(): void {
    listeners["workspace:loaded"].clear();
    listeners["document:switched"].clear();
  },
};
