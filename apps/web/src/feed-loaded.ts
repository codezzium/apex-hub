import type { HubStore } from "@apex-hub/web-store";

const LOAD_WAIT_MS = 2000;

export function feedLoaded(store: HubStore, sessionId: string, waitMs = LOAD_WAIT_MS): Promise<void> {
  return new Promise((resolve) => {
    const look = (): void => {
      if (store.getSnapshot().feeds.get(sessionId)?.loaded === true) {
        done();
      }
    };
    const stop = store.subscribe(look);
    const timer = setTimeout(() => done(), waitMs);
    const done = (): void => {
      stop();
      clearTimeout(timer);
      resolve();
    };
    store.open(sessionId);
    look();
  });
}
