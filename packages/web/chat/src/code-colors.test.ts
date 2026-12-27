import { describe, expect, test } from "bun:test";
import { type CodeText, paintCode } from "./code-colors";
import { type CodeLanguage, languageOf } from "./code-languages";
import { colorsOf, workerPainter } from "./code-painter";
import { diffOf } from "./diff-blocks";

const words = async (code: CodeText): Promise<readonly (readonly [string, string | null])[][]> => {
  const { colors, lines } = await paintCode(code);
  return code.text.split("\n").map((text, row) => {
    const line = lines[row] ?? [];
    let start = 0;
    const found: [string, string | null][] = [];
    for (let at = 0; at < line.length; at += 2) {
      const end = start + (line[at] ?? 0);
      found.push([text.slice(start, end), colors[line[at + 1] ?? -1] ?? null]);
      start = end;
    }
    return start < text.length ? [...found, [text.slice(start), null]] : found;
  });
};

describe("the colours of code", () => {
  test("python looks as in VS Code, in both themes, and a text over several lines stays one", async () => {
    const text = 'def f(a):  # not\n    """bir\n    iki"""\n    return "ş" + a';
    const dark = await words({ text, language: "python", theme: "dark" });
    expect(dark.map((line) => line.map(([part]) => part).join("")).join("\n")).toBe(text);
    expect(dark[0]).toContainEqual(["def ", "#ff7b72"]);
    expect(dark[0]).toContainEqual(["# not", "#8b949e"]);
    expect(dark[2]).toEqual([['    iki"""', "#a5d6ff"]]);
    expect(dark[3]?.[0]).toEqual(["    ", null]);
    expect(dark[3]?.[1]).toEqual(["return ", "#c586c0"]);
    const light = await words({ text, language: "python", theme: "light" });
    expect(light[0]).toContainEqual(["# not", "#6e7781"]);
  });

  test("the language is known by the name of the file, and by nothing else", () => {
    const known: Readonly<Record<string, CodeLanguage>> = {
      "a/b.py": "python",
      "x.D.TS": "typescript",
      "x.tsx": "tsx",
      "Assets/Oyun.cs": "csharp",
      Dockerfile: "docker",
      "Dockerfile.prod": "docker",
      ".env.local": "ini",
      Makefile: "makefile",
      "README.md": "markdown",
    };
    expect(Object.keys(known).map(languageOf)).toEqual(Object.values(known));
    for (const name of ["c.txt", "js", "noext", "x.constructor", "constructor", "", ".", "logo.png"]) {
      expect([name, languageOf(name)]).toEqual([name, null]);
    }
  });

  test("both sides of a change are painted, a side without lines and an unknown file are not", async () => {
    const asked: string[] = [];
    const paint = async ({ text }: CodeText) => {
      asked.push(text);
      return { colors: [], lines: [] };
    };
    const changed = diffOf("@@ -1,2 +1,2 @@\n a = 1\n-b = 2\n+b = 3\n");
    const added = diffOf("@@ -0,0 +1 @@\n+a = 1\n");
    if (changed === null || added === null) {
      throw new Error("no change");
    }
    expect(await colorsOf(paint, "x.py", changed, "dark")).toMatchObject({ theme: "dark" });
    expect(asked.splice(0)).toEqual(["a = 1\nb = 2", "a = 1\nb = 3"]);
    expect(await colorsOf(paint, "x.py", added, "dark")).toMatchObject({ old: null });
    expect(asked.splice(0)).toEqual(["a = 1"]);
    expect(await colorsOf(paint, "x.txt", changed, "dark")).toBeNull();
    const huge = { old: [], now: Array.from({ length: 12_001 }, () => "a"), removed: 0 };
    expect(await colorsOf(paint, "x.py", huge, "dark")).toBeNull();
    expect(asked).toEqual([]);
  });
});

class FakeWorker extends EventTarget {
  readonly got: { readonly id: number; readonly text: string }[] = [];
  ended = false;
  postMessage(message: { readonly id: number; readonly text: string }): void {
    this.got.push(message);
  }
  terminate(): void {
    this.ended = true;
  }
  answer(at: number, color: string): void {
    const data = { id: this.got[at]?.id, paint: { colors: [color], lines: [] } };
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

describe("the worker that paints", () => {
  const code = (text: string): CodeText => ({ text, language: "python", theme: "dark" });

  test("answers go to who asked, whatever their order", async () => {
    const made: FakeWorker[] = [];
    const paint = workerPainter(() => {
      const worker = new FakeWorker();
      made.push(worker);
      return worker as unknown as Worker;
    });
    const answers = Promise.all([paint(code("one")), paint(code("two"))]);
    expect(made[0]?.got.map(({ text }) => text)).toEqual(["one", "two"]);
    made[0]?.answer(1, "second");
    made[0]?.answer(0, "first");
    expect((await answers).map((paint) => paint?.colors[0])).toEqual(["first", "second"]);
    expect(made).toHaveLength(1);
  });

  test("one that breaks or cannot start leaves the text plain, and the next one is new", async () => {
    const made: FakeWorker[] = [];
    let refuse = true;
    const paint = workerPainter(() => {
      if (refuse) {
        throw new Error("no worker here");
      }
      const worker = new FakeWorker();
      made.push(worker);
      return worker as unknown as Worker;
    });
    expect(await paint(code("one"))).toBeNull();
    refuse = false;
    const lost = paint(code("two"));
    made[0]?.dispatchEvent(new Event("error"));
    expect([await lost, made[0]?.ended]).toEqual([null, true]);
    const next = paint(code("three"));
    made[1]?.answer(0, "new");
    expect((await next)?.colors).toEqual(["new"]);
  });
});
