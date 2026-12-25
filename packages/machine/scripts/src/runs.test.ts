import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remoteCommand, ScriptError, shQuote } from "./quote";
import {
  ATTACH_SCRIPT,
  FORGET_SCRIPT,
  INSPECT_SCRIPT,
  LIST_SCRIPT,
  QUIET,
  SEND_SCRIPT,
  START_SCRIPT,
  STOP_SCRIPT,
  wrapperScript,
} from "./runs";

describe("quoting", () => {
  test("wraps in single quotes and escapes embedded quotes", () => {
    expect(shQuote("plain")).toBe("'plain'");
    expect(shQuote('it\'s $HOME `x` "y"')).toBe(`'it'\\''s $HOME \`x\` "y"'`);
    expect(shQuote("")).toBe("''");
    expect(shQuote("x\\'; id; #.md")).toBe(`'x'\\\\''\\''; id; #.md'`);
    expect(() => shQuote("a\0b")).toThrow(ScriptError);
  });

  test("builds an sh -c command with a fixed $0", () => {
    expect(remoteCommand("echo $1", ["a b"])).toBe("sh -c 'echo $1' apex 'a b'");
    expect(() => remoteCommand("echo\r\n")).toThrow("carriage return");
  });
});

describe("wrapperScript", () => {
  test("quotes every argument and puts secrets only behind cat", () => {
    const script = wrapperScript({
      argv: ["claude", "-p", "--model", "it's"],
      cwd: "~/projects/my app",
      env: { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "1" },
      secretEnv: { CLAUDE_CODE_OAUTH_TOKEN: "~/.local/state/apex-hub/h/slots/a_1" },
      unsetEnv: ["ANTHROPIC_API_KEY"],
    });
    expect(script).toContain(`cd -- "$HOME"/'projects/my app'`);
    expect(script).toContain("unset ANTHROPIC_API_KEY");
    expect(script).toContain(
      "CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION='1'; export CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION",
    );
    expect(script).toContain(
      `CLAUDE_CODE_OAUTH_TOKEN=$(cat -- "$HOME"/'.local/state/apex-hub/h/slots/a_1' 2>/dev/null)`,
    );
    expect(script).toContain(`'claude' '-p' '--model' 'it'\\''s' <"$d/in" >>"$d/out" 2>>"$d/err" &`);
    expect(script).not.toContain("\r");
  });

  test("accepts absolute and home folders only", () => {
    expect(wrapperScript({ argv: ["x"], cwd: "/srv/app" })).toContain("cd -- '/srv/app'");
    expect(wrapperScript({ argv: ["x"], cwd: "~" })).toContain('cd -- "$HOME"');
    for (const cwd of ["relative", "", "../x"]) {
      expect(() => wrapperScript({ argv: ["x"], cwd })).toThrow("must be absolute");
    }
  });

  test("refuses bad variable names, empty commands and relative secret paths", () => {
    expect(() => wrapperScript({ argv: [], cwd: "~" })).toThrow("needs a command");
    expect(() => wrapperScript({ argv: ["x"], cwd: "~", env: { "A B": "1" } })).toThrow(
      "invalid environment",
    );
    expect(() => wrapperScript({ argv: ["x"], cwd: "~", env: { "A;rm": "1" } })).toThrow(
      "invalid environment",
    );
    expect(() => wrapperScript({ argv: ["x"], cwd: "~", unsetEnv: ["$(x)"] })).toThrow("invalid environment");
    expect(() => wrapperScript({ argv: ["x"], cwd: "~", secretEnv: { T: "slots/x" } })).toThrow(
      "secret file path",
    );
  });

  test("a cut history is given to the command as a file, and only plain ids are taken", () => {
    const argv = ["claude", "--fork-session"];
    const script = wrapperScript({
      argv,
      cwd: "~",
      history: { transcripts: ["t-1", "t-2"], points: ["p-1"] },
    });
    expect(script).toContain(`'claude' '--fork-session' --resume "$d/history.jsonl" <"$d/in"`);
    expect(script).toContain("upto t-1 p-1 || upto t-2 p-1 || { echo history");
    expect(script).toContain('$(found -n -m 1 -F -e "\\"uuid\\":\\"$2\\""');
    expect(wrapperScript({ argv, cwd: "~" })).not.toContain("history");
    for (const history of [
      { transcripts: [], points: ["p-1"] },
      { transcripts: ["t-1"], points: [] },
      { transcripts: ["../t"], points: ["p-1"] },
      { transcripts: ["t-1"], points: ['p"; rm -rf ~'] },
    ]) {
      expect(() => wrapperScript({ argv, cwd: "~", history })).toThrow("a history needs");
    }
  });

  test("scripts validate ids before touching the file system", () => {
    for (const script of [START_SCRIPT, ATTACH_SCRIPT]) {
      const firstUse = script.indexOf("$HOME");
      expect(script.indexOf("case $1 in")).toBeLessThan(firstUse);
      expect(script).not.toContain("\r");
    }
  });

  test("runs find claude in ~/.local/bin without a login shell", () => {
    const script = wrapperScript({ argv: ["claude"], cwd: "~" });
    expect(script).toContain('PATH="$HOME/.local/bin:$PATH"; export PATH');
    expect(script.indexOf("PATH=")).toBeLessThan(script.indexOf("'claude'"));
  });

  test("scripts stay within POSIX sh as dash runs it", () => {
    const all = [
      START_SCRIPT,
      ATTACH_SCRIPT,
      SEND_SCRIPT,
      STOP_SCRIPT,
      INSPECT_SCRIPT,
      LIST_SCRIPT,
      FORGET_SCRIPT,
      wrapperScript({ argv: ["x"], cwd: "~" }),
    ];
    for (const script of all) {
      expect(script).not.toMatch(/\bkill(\s+-[A-Za-z0-9]+)*\s+--\s/);
      expect(script).not.toContain("[[");
      expect(script).not.toMatch(/\bfunction\b/);
      expect(script).not.toContain("$'");
      expect(script).not.toMatch(/(^|[;{\s])local\s+[A-Za-z_]/m);
    }
  });
});

describe("the guard beside Claude", () => {
  test("looks once a minute, closes after half an hour of silence and after a day whatever happens", () => {
    const script = wrapperScript({ argv: ["claude"], cwd: "~" });
    expect(script).toContain("\n    hold sleep 60\n");
    expect(script).toContain('[ "$q" -eq 30 ] && quiet || continue');
    expect(script).toContain('if [ "$u" -lt 1440 ]; then');
    expect(script.length).toBeLessThan(4096);
  });

  test("starts after Claude and ends after the exit code is written", () => {
    const lines = wrapperScript({ argv: ["claude"], cwd: "~" }).split("\n");
    expect(lines.indexOf("w=$!")).toBeGreaterThan(lines.indexOf('echo "$c" >"$d/child"'));
    expect(lines.slice(-3)).toEqual(['wait "$c"', "finish $?", 'kill "$w" 2>/dev/null']);
  });

  test("a reader leaves its number behind, so that the guard notices a visit between two looks", () => {
    const move = 'echo "$$" >"$d/reader.$$" && mv -f -- "$d/reader.$$" "$d/reader"';
    const written = ATTACH_SCRIPT.slice(ATTACH_SCRIPT.indexOf(move));
    expect(written).toContain(move);
    expect(written).not.toContain("rm ");
  });

  test("takes other times", () => {
    const guard = { stepSeconds: 0.2, idleSteps: 5, aloneSteps: 20 };
    const script = wrapperScript({ argv: ["claude"], cwd: "~", guard });
    expect(script).toContain("\n    hold sleep 0.2\n");
    expect(script).toContain('"$q" -eq 5 ]');
    expect(script).toContain('"$u" -lt 20 ]');
  });
});

describe.skipIf(process.platform === "win32")("nothing going on, read from Claude's own lines", () => {
  const FIXTURES = join(import.meta.dir, "../../../core/transcript/fixtures/claude-2.1.346");

  const quiet = (lines: readonly string[]): boolean => {
    const dir = mkdtempSync(join(tmpdir(), "apex-quiet-"));
    try {
      writeFileSync(join(dir, "out"), lines.map((line) => `${line}\n`).join(""));
      const { exitCode, stderr } = Bun.spawnSync(["sh", "-c", `d=$1\n${QUIET}\nquiet`, "sh", dir], {
        env: { ...process.env, LC_ALL: "C" },
      });
      expect(stderr.toString()).toBe("");
      return exitCode === 0;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const fixture = (name: string): string[] =>
    readFileSync(join(FIXTURES, name), "utf8").split("\n").filter(Boolean);
  const isResult = (line: string): boolean => JSON.parse(line).type === "result";

  for (const name of readdirSync(FIXTURES)) {
    test(`${name}: busy until the first turn ends, quiet at the end unless it loops`, () => {
      const lines = fixture(name);
      const first = lines.findIndex(isResult);
      for (let count = 1; count <= first; count++) {
        expect(quiet(lines.slice(0, count))).toBe(false);
      }
      expect(quiet(lines)).toBe(name !== "loop.jsonl");
    });
  }

  const ended = JSON.stringify({ duration_api_ms: 1, result: "ok", type: "result" });
  const tasks = (list: readonly object[], more: object = {}): string =>
    JSON.stringify({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: list,
      ...more,
      uuid: "u",
    });
  const said = (content: readonly object[], parent: string | null = null): string =>
    JSON.stringify({
      type: "assistant",
      message: { role: "assistant", content },
      parent_tool_use_id: parent,
    });

  test("a Claude nobody ever wrote to has nothing going on", () => {
    expect(quiet([])).toBe(true);
    expect(quiet(['{"type":"control_response","response":{"subtype":"success"}}'])).toBe(true);
  });

  test("a task that is running or awaited counts, an ended one does not", () => {
    const task = { task_id: "b1", description: 'echo "tasks":[]' };
    expect(quiet([tasks([task]), ended])).toBe(false);
    expect(quiet([tasks([task]), ended, tasks([], { waiting_task_ids: ["a1"] })])).toBe(false);
    expect(quiet([tasks([task]), ended, tasks([])])).toBe(true);
  });

  test("lines of a background agent after the turn do not open a new one", () => {
    expect(quiet([ended, said([{ type: "text", text: "sub" }], "toolu_1")])).toBe(true);
    expect(quiet([ended, said([{ type: "text", text: "main" }])])).toBe(false);
  });

  test("a loop counts for the rest of the run", () => {
    const loop = said([{ type: "tool_use", id: "t", name: "ScheduleWakeup", input: {} }]);
    expect(quiet([loop, ended])).toBe(false);
  });

  test("text and tool input cannot pass for a line of Claude's own", () => {
    const text = `${ended}\n${tasks([])}\n{"type":"tool_use","name":"CronCreate"}`;
    expect(quiet([said([{ type: "text", text }])])).toBe(false);
    expect(quiet([said([{ type: "tool_use", id: "t", name: "x", input: { type: "result" } }])])).toBe(false);
    expect(quiet([tasks([{ task_id: "b1", description: text }]), ended])).toBe(false);
    expect(quiet([said([{ type: "text", text }]), ended])).toBe(true);
  });
});
