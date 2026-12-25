import type { DraftPort } from "@apex-hub/web-chat";

const PREFIX = "apex.draft.v1:";
export const DRAFT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export interface StorageEvents {
  addEventListener(type: "storage", listener: (event: StorageEvent) => void): void;
  removeEventListener(type: "storage", listener: (event: StorageEvent) => void): void;
}

export interface BrowserDrafts extends DraftPort {
  prune(): void;
}

function textOf(raw: string | null, now: number): string | null {
  if (raw === null) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) {
      return null;
    }
    const text: unknown = Reflect.get(value, "text");
    const at: unknown = Reflect.get(value, "at");
    return typeof text === "string" && typeof at === "number" && now - at <= DRAFT_KEEP_MS ? text : null;
  } catch {
    return null;
  }
}

export function browserDrafts(
  storage: DraftStorage,
  userId: string,
  events: StorageEvents | null,
  now: () => number = Date.now,
): BrowserDrafts {
  const prefix = `${PREFIX}${userId}:`;
  const key = (sessionId: string): string => `${prefix}${sessionId}`;
  const listeners = new Set<(sessionId: string, text: string) => void>();
  const unsaved = new Map<string, string>();
  const remove = (name: string): void => {
    try {
      storage.removeItem(name);
    } catch {
      return;
    }
  };
  const read = (sessionId: string): string => {
    const pending = unsaved.get(sessionId);
    if (pending !== undefined) {
      return pending;
    }
    let raw: string | null = null;
    try {
      raw = storage.getItem(key(sessionId));
    } catch {
      return "";
    }
    const text = textOf(raw, now());
    if (text === null && raw !== null) {
      remove(key(sessionId));
    }
    return text ?? "";
  };
  return {
    read,
    write(sessionId, text) {
      unsaved.delete(sessionId);
      if (text.trim() === "") {
        remove(key(sessionId));
      } else {
        try {
          storage.setItem(key(sessionId), JSON.stringify({ text, at: now() }));
        } catch {
          unsaved.set(sessionId, text);
        }
      }
      for (const listener of [...listeners]) {
        listener(sessionId, text);
      }
    },
    watch(listener) {
      listeners.add(listener);
      const onStorage = (event: StorageEvent): void => {
        if (event.key === null || !event.key.startsWith(prefix)) {
          return;
        }
        const sessionId = event.key.slice(prefix.length);
        unsaved.delete(sessionId);
        listener(sessionId, read(sessionId));
      };
      events?.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(listener);
        events?.removeEventListener("storage", onStorage);
      };
    },
    prune() {
      const stale: string[] = [];
      try {
        for (let index = 0; index < storage.length; index++) {
          const name = storage.key(index);
          if (name?.startsWith(PREFIX) === true && textOf(storage.getItem(name), now()) === null) {
            stale.push(name);
          }
        }
      } catch {
        return;
      }
      for (const name of stale) {
        remove(name);
      }
    },
  };
}
