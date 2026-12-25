import { useCallback, useSyncExternalStore } from "react";

export interface Kept<T> {
  read(key: string): T;
  write(key: string, next: T): void;
  forget(key: string): void;
  watch(listener: () => void): () => void;
}

export function createKept<T>(empty: T): Kept<T> {
  const values = new Map<string, T>();
  const listeners = new Set<() => void>();
  const tell = (): void => {
    for (const listener of [...listeners]) {
      listener();
    }
  };
  return {
    read: (key) => values.get(key) ?? empty,
    write: (key, next) => {
      values.set(key, next);
      tell();
    },
    forget: (key) => {
      if (values.delete(key)) {
        tell();
      }
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useKept<T>(store: Kept<T>, key: string): T {
  const read = useCallback(() => store.read(key), [store, key]);
  return useSyncExternalStore(store.watch, read);
}
