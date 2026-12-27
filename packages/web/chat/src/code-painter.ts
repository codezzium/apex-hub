import type { CodePaint, CodeText, CodeTheme } from "./code-colors";
import { languageOf } from "./code-languages";
import type { Diff } from "./diff-blocks";

export type PaintCode = (code: CodeText) => Promise<CodePaint | null>;

export interface DiffColors {
  readonly theme: CodeTheme;
  readonly old: CodePaint | null;
  readonly now: CodePaint | null;
}

const REST_MS = 60_000;
const MOST_LINES = 12_000;

export function workerPainter(open: () => Worker): PaintCode {
  let worker: Worker | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ids = 0;
  const waiting = new Map<number, (paint: CodePaint | null) => void>();
  const drop = (): void => {
    worker?.terminate();
    worker = null;
    for (const done of waiting.values()) {
      done(null);
    }
    waiting.clear();
  };
  const settle = (id: number, paint: CodePaint | null): void => {
    waiting.get(id)?.(paint);
    waiting.delete(id);
    if (waiting.size === 0) {
      timer = setTimeout(drop, REST_MS);
    }
  };
  const opened = (): Worker => {
    if (worker === null) {
      worker = open();
      worker.addEventListener(
        "message",
        ({ data }: MessageEvent<{ readonly id: number; readonly paint: CodePaint | null }>) =>
          settle(data.id, data.paint),
      );
      worker.addEventListener("error", drop);
    }
    return worker;
  };
  return (code) => {
    clearTimeout(timer);
    ids += 1;
    const id = ids;
    return new Promise((resolve) => {
      waiting.set(id, resolve);
      try {
        opened().postMessage({ ...code, id });
      } catch {
        drop();
      }
    });
  };
}

export const paintInWorker = workerPainter(
  () => new Worker(new URL("./color-worker.ts", import.meta.url), { type: "module" }),
);

export async function colorsOf(
  paint: PaintCode,
  path: string,
  { old, now, removed }: Pick<Diff, "old" | "now" | "removed">,
  theme: CodeTheme,
): Promise<DiffColors | null> {
  const language = languageOf(path);
  if (language === null || Math.max(old.length, now.length) > MOST_LINES) {
    return null;
  }
  const painted = (lines: readonly string[], wanted: boolean): Promise<CodePaint | null> =>
    wanted && lines.length > 0 ? paint({ text: lines.join("\n"), language, theme }) : Promise.resolve(null);
  const [before, after] = await Promise.all([painted(old, removed > 0), painted(now, true)]);
  return before === null && after === null ? null : { theme, old: before, now: after };
}

const DARK = "dark";

export const themeNow = (): CodeTheme =>
  document.documentElement.classList.contains(DARK) ? "dark" : "light";

export function watchTheme(changed: () => void): () => void {
  const watcher = new MutationObserver(changed);
  watcher.observe(document.documentElement, { attributeFilter: ["class"] });
  return () => watcher.disconnect();
}
