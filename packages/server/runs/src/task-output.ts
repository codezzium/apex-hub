import { withoutEscapes } from "@apex-hub/core-transcript";
import type { TaskOutput } from "@apex-hub/protocol";
import { withoutTokens } from "./tokens";

const LONGEST = 32_000;
const LONGEST_RAW = 8 * LONGEST;

const ESC = "\u001b";
const ERASED = "\0";
const REWRITTEN = new RegExp(`[\r\b${ERASED}]`);
const UNSEEN = new RegExp(`[^\\P{Cc}\n\t\r\b${ERASED}]`, "gu");

const SPLIT_SIGN = /^\uFFFD+|\uFFFD{1,3}$/g;
const HALF_SEQUENCE = /^(?:\[[\d;]*|[\d;]+)[mK]/;
const HALF_TOKEN = /^[\w-]{40,200}(?![\w-])/;

function lastState(line: string): string {
  if (!REWRITTEN.test(line)) {
    return line;
  }
  const signs: string[] = [];
  let at = 0;
  for (const sign of line) {
    if (sign === "\r") {
      at = 0;
    } else if (sign === "\b") {
      at = Math.max(0, at - 1);
    } else {
      signs.length = at;
      if (sign !== ERASED) {
        signs.push(sign);
        at += 1;
      }
    }
  }
  return signs.join("").trimEnd();
}

function asShown(raw: string): string {
  const marked = raw
    .replaceAll(`${ESC}[2K`, `\r${ERASED}`)
    .replaceAll(`${ESC}[K`, ERASED)
    .replaceAll(`${ESC}[0K`, ERASED);
  return withoutEscapes(marked).replace(UNSEEN, "").split("\n").map(lastState).join("\n");
}

function endOf(text: string, length: number): string {
  return text.slice(-length).toWellFormed().replace(SPLIT_SIGN, "");
}

export function taskOutputOf(body: object): TaskOutput {
  const output: unknown = Reflect.get(body, "output");
  const total: unknown = Reflect.get(body, "total_bytes");
  const raw = typeof output === "string" ? output : "";
  const missing =
    Reflect.get(body, "truncated") === true ||
    raw.length > LONGEST_RAW ||
    (typeof total === "number" && total > Buffer.byteLength(raw));
  const came = endOf(raw, LONGEST_RAW);
  const whole = missing ? came.replace(HALF_SEQUENCE, "").replace(HALF_TOKEN, "") : came;
  const text = withoutTokens(asShown(whole));
  return { text: endOf(text, LONGEST), cut: missing || text.length > LONGEST };
}
