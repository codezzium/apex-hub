import { type UploadedFile, UploadedFileSchema } from "@apex-hub/protocol";
import { type OutboxPort, type Outgoing, sendArgs } from "@apex-hub/web-store";

const PREFIX = "apex.outbox.v1:";
const KEEPALIVE_BYTES = 60_000;

function filesOf(value: object): readonly UploadedFile[] | null {
  const files: unknown = Reflect.get(value, "files");
  return files === undefined ? [] : (UploadedFileSchema.array().safeParse(files).data ?? null);
}

function parse(raw: string | null): Outgoing | null {
  if (raw === null) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const sessionId: unknown = Reflect.get(value, "sessionId");
  const opId: unknown = Reflect.get(value, "opId");
  const text: unknown = Reflect.get(value, "text");
  const at: unknown = Reflect.get(value, "at");
  const files = filesOf(value);
  return typeof sessionId === "string" &&
    typeof opId === "string" &&
    typeof text === "string" &&
    typeof at === "number" &&
    files !== null
    ? { sessionId, opId, text, ...(files.length === 0 ? {} : { files }), at }
    : null;
}

export function browserOutbox(storage: Storage, userId: string): OutboxPort {
  const prefix = `${PREFIX}${userId}:`;
  return {
    load() {
      const keys: string[] = [];
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key?.startsWith(prefix) === true) {
          keys.push(key);
        }
      }
      const entries: Outgoing[] = [];
      for (const key of keys) {
        const entry = parse(storage.getItem(key));
        if (entry === null) {
          storage.removeItem(key);
        } else {
          entries.push(entry);
        }
      }
      return entries.sort((a, b) => a.at - b.at);
    },
    save(entry) {
      try {
        storage.setItem(`${prefix}${entry.opId}`, JSON.stringify(entry));
        return true;
      } catch {
        return false;
      }
    },
    remove(opId) {
      storage.removeItem(`${prefix}${opId}`);
    },
  };
}

export type KeepaliveFetch = (input: string, init: RequestInit) => Promise<unknown>;

export function sendOnLeave(unsent: readonly Outgoing[], fetcher: KeepaliveFetch): number {
  let budget = KEEPALIVE_BYTES;
  let sent = 0;
  for (const entry of unsent) {
    const body = JSON.stringify({ args: sendArgs(entry), opId: entry.opId });
    const size = new TextEncoder().encode(body).length;
    if (size > budget) {
      continue;
    }
    budget -= size;
    sent += 1;
    fetcher("/api/op/sessions.send", {
      method: "POST",
      keepalive: true,
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body,
    }).catch(() => undefined);
  }
  return sent;
}
