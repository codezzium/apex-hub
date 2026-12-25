export interface DraftPort {
  read(sessionId: string): string;
  write(sessionId: string, text: string): void;
  watch(listener: (sessionId: string, text: string) => void): () => void;
}

export function sameDraft(a: string, b: string): boolean {
  return a === b || (a.trim() === "" && b.trim() === "");
}

export function restoreDraft(port: DraftPort, sessionId: string, text: string): void {
  const current = port.read(sessionId);
  if (text === "") {
    return;
  }
  if (current.trim() === "") {
    port.write(sessionId, text);
  } else if (current !== text && !current.startsWith(`${text}\n\n`)) {
    port.write(sessionId, `${text}\n\n${current}`);
  }
}

export function memoryDrafts(): DraftPort {
  const texts = new Map<string, string>();
  const listeners = new Set<(sessionId: string, text: string) => void>();
  return {
    read: (sessionId) => texts.get(sessionId) ?? "",
    write: (sessionId, text) => {
      if (text.trim() === "") {
        texts.delete(sessionId);
      } else {
        texts.set(sessionId, text);
      }
      for (const listener of [...listeners]) {
        listener(sessionId, text);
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
