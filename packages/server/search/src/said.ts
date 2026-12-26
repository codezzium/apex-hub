import type { EventRow } from "@apex-hub/server-journal";
import { READ_CHARS } from "./words";

export type Role = "user" | "claude";

export interface Said {
  readonly role: Role;
  readonly body: string;
}

function textBlocks(message: unknown): string[] {
  const content: unknown =
    typeof message === "object" && message !== null ? Reflect.get(message, "content") : null;
  if (typeof content === "string") {
    return [content];
  }
  return (Array.isArray(content) ? content : []).flatMap((block: unknown) => {
    const type: unknown = typeof block === "object" && block !== null ? Reflect.get(block, "type") : null;
    const text: unknown = type === "text" ? Reflect.get(Object(block), "text") : null;
    return typeof text === "string" && text.trim() !== "" ? [text] : [];
  });
}

export function saidIn({ kind, payload }: Pick<EventRow, "kind" | "payload">): Said | null {
  if (kind === "assistant" && !payload.includes('"text"')) {
    return null;
  }
  let line: unknown;
  try {
    line = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof line !== "object" || line === null) {
    return null;
  }
  const ownError = kind === "assistant" && Boolean(Reflect.get(line, "error"));
  const texts = ownError ? [] : textBlocks(Reflect.get(line, "message"));
  const body = texts.join("\n").slice(0, READ_CHARS).replaceAll("\0", "").toWellFormed().normalize("NFC");
  return body.trim() === "" ? null : { role: kind === "assistant" ? "claude" : "user", body };
}
