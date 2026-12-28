import { unixPath, withoutEscapes } from "@apex-hub/core-transcript";
import { PARAM_CHARS, type Rewind } from "@apex-hub/protocol";
import { withoutTokens } from "./tokens";

export type RewindAnswer =
  | { readonly kind: "can"; readonly view: Rewind }
  | { readonly kind: "nothing" }
  | { readonly kind: "none" }
  | { readonly kind: "cannot"; readonly text: string };

const MOST_FILES = 200;
const LONGEST_PATH = 1024;
const HIDDEN_SIGNS = /\p{Cf}|(?!\s)\p{Cc}/gu;
const NO_CHECKPOINT =
  /\b(?:no|find) (?:\w+ ){0,3}(?:checkpoint|snapshot)|(?:checkpoint|snapshot)s?\b[^.:]*\bnot (?:be )?found\b/i;

function clean(text: string): string {
  return withoutTokens(withoutEscapes(text).replaceAll(HIDDEN_SIGNS, "")).replaceAll(/[^\S ]+/g, " ");
}

function oneLine(text: string): string {
  const line = clean(text).replaceAll(/ {2,}/g, " ").trim();
  return line.length <= PARAM_CHARS ? line : `${line.slice(0, PARAM_CHARS - 1).trimEnd()}…`;
}

function shownPath(raw: unknown, base: string): string[] {
  if (typeof raw !== "string") {
    return [];
  }
  const whole = unixPath(raw);
  const inside = whole.length > base.length && whole.startsWith(base);
  const path = clean(inside ? whole.slice(base.length) : whole);
  return path === "" || path.length > LONGEST_PATH ? [] : [path];
}

function lineCount(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function markOf(changed: readonly unknown[], added: number, removed: number): string {
  return Bun.hash(JSON.stringify([changed.map(String).sort(), added, removed])).toString(36);
}

export function rewindOf(body: object, cwd: string): RewindAnswer {
  if (Reflect.get(body, "canRewind") !== true) {
    const error: unknown = Reflect.get(body, "error");
    const text = typeof error === "string" ? oneLine(error) : "";
    return NO_CHECKPOINT.test(text) ? { kind: "none" } : { kind: "cannot", text };
  }
  const changed: unknown = Reflect.get(body, "filesChanged");
  if (!Array.isArray(changed) || changed.length === 0) {
    return { kind: "nothing" };
  }
  const base = `${cwd}/`.replaceAll(/\/{2,}/g, "/");
  const files = changed.flatMap((path) => shownPath(path, base)).slice(0, MOST_FILES);
  const added = lineCount(Reflect.get(body, "insertions"));
  const removed = lineCount(Reflect.get(body, "deletions"));
  return {
    kind: "can",
    view: {
      files,
      more: changed.length - files.length,
      added,
      removed,
      mark: markOf(changed, added, removed),
    },
  };
}
