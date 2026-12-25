import { UploadedFileSchema } from "@apex-hub/protocol";
import type { FileKeep, KeptFile } from "@apex-hub/web-chat";
import type { StorageEvents } from "./drafts";

const PREFIX = "apex.file.v1:";
const CUT = "apex.cut.v1:";
export const FILE_KEEP_MS = 24 * 60 * 60 * 1000;

type FileStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

function jsonOf(raw: string | null): unknown {
  try {
    return JSON.parse(raw ?? "null");
  } catch {
    return null;
  }
}

function fileOf(raw: string | null, now: number): KeptFile | null {
  const value = jsonOf(raw);
  const parsed = UploadedFileSchema.safeParse(value);
  if (!parsed.success || typeof value !== "object" || value === null) {
    return null;
  }
  const sessionId: unknown = Reflect.get(value, "sessionId");
  const addedAt: unknown = Reflect.get(value, "addedAt");
  const uploadedAt: unknown = Reflect.get(value, "uploadedAt");
  return typeof sessionId === "string" &&
    typeof addedAt === "number" &&
    typeof uploadedAt === "number" &&
    now - uploadedAt <= FILE_KEEP_MS
    ? { ...parsed.data, sessionId, addedAt, uploadedAt }
    : null;
}

export function browserFiles(
  storage: FileStorage,
  tab: FileStorage,
  userId: string,
  events: StorageEvents | null,
  now: () => number = Date.now,
): FileKeep {
  const prefix = `${PREFIX}${userId}:`;
  const cutKey = `${CUT}${userId}`;
  const keyOf = (sessionId: string, id: string): string => `${prefix}${sessionId}:${id}`;
  const quietly = (work: () => void): void => {
    try {
      work();
    } catch {
      return;
    }
  };
  return {
    load() {
      const files: KeptFile[] = [];
      let cut: readonly string[] = [];
      quietly(() => {
        const names = Array.from({ length: storage.length }, (_, index) => storage.key(index));
        for (const name of names) {
          if (name?.startsWith(PREFIX) !== true) {
            continue;
          }
          const file = fileOf(storage.getItem(name), now());
          if (file === null) {
            storage.removeItem(name);
          } else if (name.startsWith(prefix)) {
            files.push(file);
          }
        }
      });
      quietly(() => {
        const left = jsonOf(tab.getItem(cutKey));
        tab.removeItem(cutKey);
        cut = Array.isArray(left) ? left.filter((sessionId) => typeof sessionId === "string") : [];
      });
      return { files: files.sort((a, b) => a.addedAt - b.addedAt), cut };
    },
    save(file) {
      quietly(() => storage.setItem(keyOf(file.sessionId, file.id), JSON.stringify(file)));
    },
    remove(sessionId, id) {
      quietly(() => storage.removeItem(keyOf(sessionId, id)));
    },
    watch(listener) {
      events?.addEventListener("storage", ({ key }) => {
        if (key?.startsWith(prefix) === true) {
          const [sessionId = "", id = ""] = key.slice(prefix.length).split(":");
          listener(sessionId, id, fileOf(storage.getItem(key), now()));
        }
      });
    },
    leave(sessionIds) {
      quietly(() =>
        sessionIds.length === 0 ? tab.removeItem(cutKey) : tab.setItem(cutKey, JSON.stringify(sessionIds)),
      );
    },
  };
}
