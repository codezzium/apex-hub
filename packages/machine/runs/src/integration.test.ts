import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { type GuardTimes, remoteCommand, SEND_SCRIPT, shQuote } from "@apex-hub/machine-scripts";
import { hopKey, MachineConnection, type PinnedKey } from "@apex-hub/machine-ssh";
import { type Attachment, RunHost, type RunOffsets } from "./host";
import type { RunLine } from "./lines";

interface TestEnv {
  readonly configPath: string;
  readonly identityFile: string;
  readonly marker: string;
  readonly pins: Readonly<Record<string, readonly PinnedKey[]>>;
}

const envPath = process.env.APEX_SSH_TEST_ENV;
const env: TestEnv | null = envPath === undefined ? null : JSON.parse(await readFile(envPath, "utf8"));
const LONG = 60_000;
const hubId = `test-${randomBytes(4).toString("hex")}`;

function open(e: TestEnv): MachineConnection {
  return new MachineConnection({
    alias: "m1",
    configPath: e.configPath,
    identityFile: e.identityFile,
    pins: (hop) => e.pins[hopKey(hop)] ?? [],
    keepaliveIntervalMs: 1000,
    keepaliveCountMax: 2,
    backoffBaseMs: 200,
  });
}

const newRunId = (): string => `r_${randomBytes(6).toString("hex")}`;

function waitFor(check: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async (): Promise<void> => {
      if (await check()) {
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        reject(new Error(`timed out waiting for ${what}`));
      } else {
        setTimeout(tick, 50);
      }
    };
    void tick();
  });
}

describe.skipIf(env === null)("machine-runs against real sshd", () => {
  const e = env as TestEnv;
  let connection: MachineConnection;
  let host: RunHost;

  beforeAll(async () => {
    connection = open(e);
    host = new RunHost(connection, hubId);
    await connection.connect();
  });

  afterAll(async () => {
    await connection.exec(`rm -rf "$HOME/.local/state/apex-hub/${hubId}"`).catch(() => undefined);
    await connection.close();
    await appendFile(e.marker, "machine-runs\n");
  });

  const collect = async (runId: string, offsets: RunOffsets = { out: 0, err: 0 }, via = host) => {
    const lines: RunLine[] = [];
    const attachment: Attachment = await via.attach(runId, offsets, (batch) => lines.push(...batch));
    return { lines, attachment };
  };

  const processCount = async (pattern: string): Promise<number> => {
    const out = (await connection.exec(`pgrep -c -f "[${pattern.slice(0, 1)}]${pattern.slice(1)}" || true`))
      .stdout;
    return Number(out.trim() || "0");
  };

  test(
    "starts a run, sends lines and reads them back with exact offsets",
    async () => {
      const runId = newRunId();
      const first = await host.start({ runId, argv: ["cat"], cwd: "~" });
      expect(first.existing).toBe(false);
      const again = await host.start({ runId, argv: ["cat"], cwd: "~" });
      expect(again).toEqual({ pid: first.pid, existing: true });
      const { lines, attachment } = await collect(runId);
      const writer = await host.writer(runId);
      for (const text of ["one", "iki ğüşİ", "three"]) {
        await writer.send(text);
      }
      await waitFor(() => lines.length === 3, 5000, "three lines");
      expect(lines.map((l) => [l.text, l.from, l.to])).toEqual([
        ["one", 0, 4],
        ["iki ğüşİ", 4, 4 + Buffer.byteLength("iki ğüşİ\n")],
        ["three", lines[1]?.to ?? -1, (lines[1]?.to ?? 0) + 6],
      ]);
      expect((await host.inspect(runId)).state).toBe("running");
      const stopped = await host.stop(runId, "stopped", 2000);
      expect(stopped).toMatchObject({ state: "exited", exitCode: 143, reason: "stopped" });
      expect((await attachment.done).kind).toBe("ended");
      await writer.close();
    },
    LONG,
  );

  test(
    "a history is cut behind the given line, in the first transcript that holds it",
    async () => {
      const [older, newer, first, second, third] = Array.from({ length: 5 }, () => crypto.randomUUID());
      const folder = `$HOME/.claude/projects/-${hubId}`;
      const line = (uuid = "", parentUuid = "") => JSON.stringify({ parentUuid, type: "user", uuid });
      const lines = [line(first), line(second, first), line(third, second)];
      const show = 'while [ $# -gt 0 ]; do [ "$1" = --resume ] && cat -- "$2"; shift; done';
      const startFrom = async (points: readonly string[]) => {
        const runId = newRunId();
        await host.start({
          runId,
          argv: ["sh", "-c", show, "claude", "--fork-session"],
          cwd: "~",
          history: { transcripts: [newer ?? "", older ?? ""], points },
        });
        await waitFor(async () => (await host.inspect(runId)).state === "exited", 5000, "the end");
        const { lines: got, attachment } = await collect(runId);
        await attachment.done;
        return { text: got.map(({ text }) => text), info: await host.inspect(runId) };
      };
      try {
        await connection.exec(
          `mkdir -p "${folder}" && printf '%s\\n' ${lines.map(shQuote).join(" ")} >"${folder}/${older}.jsonl" && printf '%s\\n' ${shQuote(line(third, second))} >"${folder}/${newer}.jsonl"`,
        );
        expect((await startFrom([second ?? ""])).text).toEqual(lines.slice(0, 2));
        expect((await startFrom([crypto.randomUUID(), first ?? ""])).text).toEqual(lines.slice(0, 1));
        expect((await startFrom([third ?? "", first ?? ""])).text).toEqual([line(third, second)]);
        await connection.exec(`head -c 512 /dev/zero >"${folder}/${newer}.jsonl"`);
        await connection.exec(
          `{ head -c 512 /dev/zero; echo; cat "${folder}/${older}.jsonl"; } >"${folder}/${older}.new" && mv "${folder}/${older}.new" "${folder}/${older}.jsonl"`,
        );
        expect((await startFrom([second ?? ""])).text.slice(1)).toEqual(lines.slice(0, 2));
        const lost = await startFrom([crypto.randomUUID()]);
        expect([lost.text, lost.info.exitCode, lost.info.reason]).toEqual([[], 93, "history"]);
      } finally {
        await connection.exec(`rm -rf "${folder}"`);
      }
    },
    LONG,
  );

  test(
    "a reattach resumes at the exact byte with nothing lost or doubled",
    async () => {
      const runId = newRunId();
      await host.start({
        runId,
        argv: ["sh", "-c", 'i=0; while [ $i -lt 300 ]; do echo "line $i"; i=$((i+1)); sleep 0.01; done'],
        cwd: "~",
      });
      const firstPart = await collect(runId);
      await waitFor(() => firstPart.lines.length >= 40, 10_000, "forty lines");
      const end = await firstPart.attachment.detach();
      expect(end.kind).toBe("detached");
      await Bun.sleep(400);
      const rest = await collect(runId, end.offsets);
      const finished = await rest.attachment.done;
      expect(finished.kind).toBe("ended");
      const texts = [...firstPart.lines, ...rest.lines].map((l) => l.text);
      expect(texts).toEqual(Array.from({ length: 300 }, (_, i) => `line ${i}`));
      expect((await host.inspect(runId)).exitCode).toBe(0);
    },
    LONG,
  );

  test(
    "a writer that dies or closes in the middle of a line leaves no half line behind",
    async () => {
      const runId = newRunId();
      await host.start({ runId, argv: ["cat"], cwd: "~" });
      const { lines } = await collect(runId);
      for (const [index, ending] of (["kill", "end"] as const).entries()) {
        let readyText = "";
        const raw = await connection.stream(remoteCommand(SEND_SCRIPT, [hubId, runId]), {
          onStdout: (chunk) => (readyText += Buffer.from(chunk).toString()),
        });
        await waitFor(() => readyText.includes("ready"), 5000, "raw writer ready");
        await raw.write(`1000\n${"x".repeat(500)}`);
        await Bun.sleep(200);
        if (ending === "kill") {
          await raw.kill();
        } else {
          raw.end();
          await raw.done;
        }
        const writer = await host.writer(runId);
        await writer.send(`hello ${ending}`);
        await waitFor(() => lines.length >= index + 1, 5000, "hello");
        await writer.close();
      }
      await Bun.sleep(200);
      expect(lines.map((l) => l.text)).toEqual(["hello kill", "hello end"]);
      expect((await host.inspect(runId)).state).toBe("running");
      await host.stop(runId, "stopped", 1000);
    },
    LONG,
  );

  test(
    "a second writer replaces the first one",
    async () => {
      const runId = newRunId();
      await host.start({ runId, argv: ["cat"], cwd: "~" });
      const { lines } = await collect(runId);
      const first = await host.writer(runId);
      await first.send("from first");
      const started = Date.now();
      const second = await host.writer(runId);
      expect(Date.now() - started).toBeLessThan(1500);
      await Promise.race([
        first.done,
        Bun.sleep(5000).then(() => Promise.reject(new Error("first writer kept running"))),
      ]);
      await expect(first.send("late")).rejects.toThrow();
      await second.send("from second");
      await waitFor(() => lines.length === 2, 5000, "two lines");
      expect(lines.map((l) => l.text)).toEqual(["from first", "from second"]);
      await second.close();
      await host.stop(runId, "stopped", 1000);
    },
    LONG,
  );

  test(
    "multi-megabyte lines pass through intact",
    async () => {
      const runId = newRunId();
      await host.start({ runId, argv: ["cat"], cwd: "~" });
      const { lines } = await collect(runId);
      const writer = await host.writer(runId);
      const big = randomBytes(1536 * 1024).toString("base64");
      await writer.send(big);
      await writer.send("after");
      await waitFor(() => lines.length === 2, 20_000, "big line");
      const hash = (text: string) => createHash("sha256").update(text).digest("hex");
      expect(hash(lines[0]?.text ?? "")).toBe(hash(big));
      expect(lines[1]?.text).toBe("after");
      await expect(writer.send("a\nb")).rejects.toThrow("line break");
      await writer.close();
      await host.stop(runId, "stopped", 1000);
    },
    LONG,
  );

  test(
    "stop leaves processes alone whose numbers only happen to stand in an old run",
    async () => {
      const folder = `$HOME/.local/state/apex-hub/${hubId}/runs`;
      for (const booted of ["cat /proc/sys/kernel/random/boot_id", "echo another-start"]) {
        const runId = newRunId();
        const marker = String(4_000_000 + Math.floor(Math.random() * 1_000_000));
        await connection.exec(
          `mkdir -p "${folder}/${runId}" && cd "${folder}/${runId}" && mkfifo in && : >out && : >err && { ${booted}; } >boot && { setsid sleep ${marker} </dev/null >/dev/null 2>&1 & p=$!; for f in child pid keeper writer; do echo $p >$f; done; }`,
        );
        expect(await processCount(`sleep ${marker}`)).toBe(1);
        expect(await host.stop(runId, "stopped", 200)).toMatchObject({ state: "exited", exitCode: 137 });
        expect(await processCount(`sleep ${marker}`)).toBe(1);
        await connection.exec(`pkill -f "sleep ${marker}"`);
      }
    },
    LONG,
  );

  test(
    "stop escalates to KILL for a process that ignores TERM and leaves nothing behind",
    async () => {
      const runId = newRunId();
      const marker = `apex-stubborn-${randomBytes(3).toString("hex")}`;
      await host.start({
        runId,
        argv: ["sh", "-c", `trap '' TERM; while :; do sleep 1; done # ${marker}`],
        cwd: "~",
      });
      expect(await processCount(marker)).toBe(1);
      const started = Date.now();
      const info = await host.stop(runId, "stopped", 500);
      expect(Date.now() - started).toBeLessThan(2500);
      expect(info).toMatchObject({ state: "exited", exitCode: 137, reason: "killed" });
      await Bun.sleep(300);
      expect(await processCount(marker)).toBe(0);
    },
    LONG,
  );

  test(
    "reports the exit code and the unterminated last line",
    async () => {
      const runId = newRunId();
      await host.start({ runId, argv: ["sh", "-c", "printf 'a\\nb'; echo oops >&2; exit 3"], cwd: "~" });
      await waitFor(async () => (await host.inspect(runId)).state === "exited", 5000, "exit");
      const info = await host.inspect(runId);
      expect(info).toMatchObject({ exitCode: 3, reason: null, outSize: 3, errSize: 5 });
      const { lines, attachment } = await collect(runId);
      const end = await attachment.done;
      expect(end).toEqual({ kind: "ended", offsets: { out: 3, err: 5 } });
      expect(lines.filter((l) => l.stream === "out")).toEqual([
        { stream: "out", text: "a", from: 0, to: 2, complete: true },
        { stream: "out", text: "b", from: 2, to: 3, complete: false },
      ]);
      expect(lines.filter((l) => l.stream === "err").map((l) => l.text)).toEqual(["oops"]);
    },
    LONG,
  );

  test(
    "a missing folder or secret ends the run with a reason",
    async () => {
      const cwdRun = newRunId();
      await host.start({ runId: cwdRun, argv: ["true"], cwd: "/nonexistent/folder" });
      expect(await host.inspect(cwdRun)).toMatchObject({ state: "exited", exitCode: 91, reason: "cwd" });
      const secretRun = newRunId();
      await host.start({
        runId: secretRun,
        argv: ["true"],
        cwd: "~",
        secretEnv: { TOKEN_X: `~/.local/state/apex-hub/${hubId}/slots/missing` },
      });
      expect(await host.inspect(secretRun)).toMatchObject({
        state: "exited",
        exitCode: 92,
        reason: "secret",
      });
    },
    LONG,
  );

  test(
    "secrets are read on the machine and never appear in a command line",
    async () => {
      const secret = `sk-ant-oat01-${randomBytes(24).toString("hex")}`;
      const slot = `.local/state/apex-hub/${hubId}/slots/a_1`;
      await connection.exec(
        `mkdir -p "$HOME/${slot.split("/").slice(0, -1).join("/")}" && umask 077 && cat > "$HOME/${slot}"`,
        {
          stdin: secret,
        },
      );
      const runId = newRunId();
      await host.start({
        runId,
        argv: ["sh", "-c", 'printf %s "$TOKEN_X" | sha256sum; sleep 3'],
        cwd: "~",
        secretEnv: { TOKEN_X: `~/${slot}` },
        env: { VISIBLE: "yes" },
        unsetEnv: ["ANTHROPIC_API_KEY"],
      });
      const { lines } = await collect(runId);
      await waitFor(() => lines.length >= 1, 5000, "hash line");
      expect(lines[0]?.text.split(" ")[0]).toBe(createHash("sha256").update(secret).digest("hex"));
      const commandLines = await connection.exec("ps -eo args");
      expect(commandLines.stdout).not.toContain(secret);
      const wrapper = await connection.exec(
        `cat "$HOME/.local/state/apex-hub/${hubId}/runs/${runId}/wrapper"`,
      );
      expect(wrapper.stdout).not.toContain(secret);
      await host.stop(runId, "stopped", 1000);
    },
    LONG,
  );

  test(
    "lists runs, refuses to forget a running one and forgets an ended one",
    async () => {
      const running = newRunId();
      const ended = newRunId();
      await host.start({ runId: running, argv: ["sleep", "30"], cwd: "~" });
      await host.start({ runId: ended, argv: ["true"], cwd: "~" });
      await waitFor(async () => (await host.inspect(ended)).state === "exited", 5000, "ended run");
      const listed = await host.list();
      expect(listed.find((r) => r.runId === running)?.state).toBe("running");
      expect(listed.find((r) => r.runId === ended)?.state).toBe("exited");
      expect(await host.forget(running)).toBe(false);
      expect(await host.forget(ended)).toBe(true);
      expect((await host.inspect(ended)).state).toBe("missing");
      await expect((await host.attach(ended, { out: 0, err: 0 }, () => {})).done).resolves.toMatchObject({
        kind: "missing",
      });
      await host.stop(running, "stopped", 1000);
      expect(await host.forget(running)).toBe(true);
    },
    LONG,
  );

  test(
    "a run outlives the hub's connection and is found and read again",
    async () => {
      const runId = newRunId();
      const first = open(e);
      const firstHost = new RunHost(first, hubId);
      await firstHost.start({
        runId,
        argv: ["sh", "-c", 'i=0; while [ $i -lt 40 ]; do echo "tick $i"; i=$((i+1)); sleep 0.05; done'],
        cwd: "~",
      });
      const before = await collect(runId, { out: 0, err: 0 }, firstHost);
      await waitFor(() => before.lines.length >= 5, 5000, "first ticks");
      const offsets = before.attachment.offsets();
      await first.close();
      await Bun.sleep(1500);
      const second = open(e);
      const secondHost = new RunHost(second, hubId);
      try {
        expect((await secondHost.list()).some((r) => r.runId === runId)).toBe(true);
        const after = await collect(runId, offsets, secondHost);
        expect((await after.attachment.done).kind).toBe("ended");
        const seen = [...before.lines.filter((l) => l.to <= offsets.out), ...after.lines].map((l) => l.text);
        expect(seen).toEqual(Array.from({ length: 40 }, (_, i) => `tick ${i}`));
        expect(await processCount(`tail -c .*${runId}/`)).toBe(0);
      } finally {
        await second.close();
      }
    },
    LONG,
  );

  test(
    "a new attach replaces the old one, even when the old connection is still open",
    async () => {
      const runId = newRunId();
      await host.start({ runId, argv: ["sleep", "30"], cwd: "~" });
      const other = open(e);
      try {
        const old = await collect(runId, { out: 0, err: 0 }, new RunHost(other, hubId));
        await waitFor(async () => (await processCount(`tail -c .*${runId}/`)) === 2, 5000, "old tails");
        const fresh = await collect(runId);
        expect((await old.attachment.done).kind).toBe("replaced");
        await waitFor(async () => (await processCount(`tail -c .*${runId}/`)) === 2, 5000, "new tails only");
        await host.stop(runId, "stopped", 1000);
        expect((await fresh.attachment.done).kind).toBe("ended");
      } finally {
        await other.close();
      }
    },
    LONG,
  );

  test(
    "detaching in the middle of a line never splits it",
    async () => {
      const runId = newRunId();
      await host.start({
        runId,
        argv: [
          "sh",
          "-c",
          'i=0; while [ $i -lt 12 ]; do printf "half-$i"; sleep 0.15; printf -- "-whole\\n"; i=$((i+1)); done',
        ],
        cwd: "~",
      });
      const complete: string[] = [];
      let offsets: RunOffsets = { out: 0, err: 0 };
      for (;;) {
        const part = await collect(runId, offsets);
        await Bun.sleep(220);
        const end =
          (await host.inspect(runId)).state === "exited"
            ? await part.attachment.done
            : await part.attachment.detach();
        complete.push(...part.lines.filter((l) => l.complete).map((l) => l.text));
        offsets = end.offsets;
        if (end.kind === "ended") {
          break;
        }
      }
      expect(complete).toEqual(Array.from({ length: 12 }, (_, i) => `half-${i}-whole`));
    },
    LONG,
  );

  test(
    "a dropped attach does not leave tail processes on the machine",
    async () => {
      const runId = newRunId();
      await host.start({ runId, argv: ["sleep", "30"], cwd: "~" });
      const other = open(e);
      const otherHost = new RunHost(other, hubId);
      await collect(runId, { out: 0, err: 0 }, otherHost);
      await waitFor(async () => (await processCount(`tail -c .*${runId}/`)) === 2, 5000, "tails");
      await other.close();
      await waitFor(async () => (await processCount(`tail -c .*${runId}/`)) === 0, 8000, "tails gone");
      await host.stop(runId, "stopped", 1000);
    },
    LONG,
  );

  test(
    "clearing deletes every folder that is not in use and ends a run nobody knows, but no other process",
    async () => {
      const own = new RunHost(connection, `${hubId}-clear`);
      const root = `$HOME/.local/state/apex-hub/${hubId}-clear`;
      const [kept, ended, unknown, reused] = [newRunId(), newRunId(), newRunId(), newRunId()];
      try {
        await own.clear(() => false);
        for (const runId of [kept, unknown]) {
          await own.start({ runId, argv: ["cat"], cwd: "~" });
        }
        await own.start({ runId: ended, argv: ["true"], cwd: "~" });
        await waitFor(async () => (await own.inspect(ended)).state === "exited", 5000, "the short run");
        const other = await connection.exec(
          `sleep 60 >/dev/null 2>&1 </dev/null & p=$!; d="${root}/runs/${reused}"; mkdir -p "$d"; echo "$p" >"$d/pid"; echo "$p" >"$d/child"; cat /proc/sys/kernel/random/boot_id >"$d/boot"; echo "$p"`,
        );
        const pid = Number(other.stdout.trim());
        await own.clear((runId) => runId === kept);
        expect((await own.list()).map(({ runId, state }) => [runId, state])).toEqual([[kept, "running"]]);
        expect(await processCount(`runs/${unknown}`)).toBe(0);
        expect((await connection.exec(`kill -0 ${pid} && echo alive`)).stdout.trim()).toBe("alive");
        await connection.exec(`kill ${pid}`);
        await own.clear(() => false);
        expect(await own.list()).toEqual([]);
        await connection.exec(
          `cd "${root}/runs" && i=0; while [ $i -lt 1100 ]; do mkdir "r_many$i"; echo 0 >"r_many$i/exit"; i=$((i+1)); done`,
        );
        await own.clear(() => false);
        expect((await connection.exec(`ls -A "${root}/runs" | wc -l`)).stdout.trim()).toBe("0");
      } finally {
        await connection.exec(`rm -rf "${root}"`).catch(() => undefined);
      }
    },
    LONG,
  );

  const done = '{"duration_api_ms":1,"type":"result","result":"ok"}';
  const talker = (...lines: string[]): string[] => [
    "sh",
    "-c",
    'printf "%s\\n" "$@"; exec cat',
    "talker",
    ...lines,
  ];

  const startGuarded = async (argv: readonly string[], guard: GuardTimes): Promise<string> => {
    const runId = newRunId();
    await host.start({ runId, argv, cwd: "~", guard });
    return runId;
  };

  const stateOf = async (runId: string): Promise<string> => (await host.inspect(runId)).state;
  const exited = (runId: string, what: string, ms = 15_000): Promise<void> =>
    waitFor(async () => (await stateOf(runId)) === "exited", ms, what);

  test.concurrent(
    "a claude nobody reads is closed as idle, but not while a turn, a task or a loop goes on",
    async () => {
      const guard = { stepSeconds: 0.2, idleSteps: 5, aloneSteps: 30 };
      const task =
        '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"b1"}],"uuid":"u"}';
      const loop =
        '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t","name":"CronCreate","input":{}}]},"parent_tool_use_id":null}';
      const open = `{"type":"assistant","message":{"content":[{"type":"text","text":${JSON.stringify(done)}}]},"parent_tool_use_id":null}`;
      const idle = await startGuarded(
        talker(done, '{"type":"command_lifecycle","command_uuid":"c","state":"completed"}'),
        guard,
      );
      const busy = [
        await startGuarded(talker(done, open), guard),
        await startGuarded(talker(task, done), guard),
        await startGuarded(talker(loop, done), guard),
      ];
      await exited(idle, "the idle run");
      expect(await host.inspect(idle)).toMatchObject({ exitCode: 143, reason: "idle" });
      await Bun.sleep(800);
      expect(await Promise.all(busy.map(stateOf))).toEqual(["running", "running", "running"]);
      const { lines, attachment } = await collect(idle);
      expect((await attachment.done).kind).toBe("ended");
      expect(lines[0]?.text).toBe(done);
      for (const runId of busy) {
        await exited(runId, "the busy run after the long time");
        expect(await host.inspect(runId)).toMatchObject({ exitCode: 143, reason: "idle" });
      }
      for (const runId of [idle, ...busy]) {
        await waitFor(async () => (await processCount(`runs/${runId}`)) === 0, 2000, "no process left");
      }
    },
    LONG,
  );

  test.concurrent(
    "a reader keeps an idle claude open and every visit starts the time again",
    async () => {
      const read = await startGuarded(talker(done), { stepSeconds: 0.2, idleSteps: 3, aloneSteps: 5 });
      const visited = await startGuarded(talker(done), { stepSeconds: 0.7, idleSteps: 3, aloneSteps: 4 });
      const { attachment } = await collect(read);
      for (let visit = 0; visit < 5; visit++) {
        await Bun.sleep(900);
        const visitor = await collect(visited);
        await waitFor(() => visitor.lines.length === 1, 5000, "the visitor's line");
        await visitor.attachment.detach();
      }
      expect(await Promise.all([read, visited].map(stateOf))).toEqual(["running", "running"]);
      await attachment.detach();
      for (const runId of [read, visited]) {
        await exited(runId, "the run nobody reads any more");
        expect(await host.inspect(runId)).toMatchObject({ exitCode: 143, reason: "idle" });
      }
    },
    LONG,
  );

  test.concurrent(
    "a hub that comes back while claude is being closed reads its last line and the reason",
    async () => {
      const runId = await startGuarded(
        ["sh", "-c", `trap 'sleep 1.5; echo bye; exit 0' TERM; echo '${done}'; while :; do sleep 0.1; done`],
        { stepSeconds: 0.2, idleSteps: 2, aloneSteps: 50 },
      );
      await waitFor(async () => (await host.inspect(runId)).reason === "idle", 10_000, "the close");
      expect(await stateOf(runId)).toBe("running");
      const { lines, attachment } = await collect(runId);
      expect((await attachment.done).kind).toBe("ended");
      expect(lines.map((line) => line.text)).toEqual([done, "bye"]);
      expect(await host.inspect(runId)).toMatchObject({ state: "exited", exitCode: 0, reason: "idle" });
    },
    LONG,
  );

  test.concurrent(
    "a claude that does not end when it is closed as idle is ended with everything it started",
    async () => {
      const marker = `apex-deaf-${randomBytes(3).toString("hex")}`;
      const runId = await startGuarded(
        ["sh", "-c", `trap '' TERM; sleep 4221 & echo '${done}'; while :; do sleep 1; done # ${marker}`],
        { stepSeconds: 0.2, idleSteps: 2, aloneSteps: 50 },
      );
      await exited(runId, "the hard end", 20_000);
      expect(await host.inspect(runId)).toMatchObject({ exitCode: 137, reason: "idle" });
      await waitFor(async () => (await processCount("sleep 4221")) === 0, 2000, "what it started to go");
      await waitFor(async () => (await processCount(marker)) === 0, 2000, "the process to go");
      expect(await processCount(`runs/${runId}`)).toBe(0);
    },
    LONG,
  );

  const folder = (runId: string): string => `$HOME/.local/state/apex-hub/${hubId}/runs/${runId}`;
  const again = (step: string): string =>
    `i=0; while [ $i -lt 10 ]; do i=$((i+1)); ${step}; sleep 0.8; done; echo over; exec cat`;

  test.concurrent(
    "a visit starts both times again, new output only the short one",
    async () => {
      const start = async (first: string, step: string, times: Partial<GuardTimes>): Promise<string> => {
        const runId = newRunId();
        const guard = { stepSeconds: 0.2, idleSteps: 1000, aloneSteps: 1000, ...times };
        const argv = ["sh", "-c", `d="${folder(runId)}"; echo '${first}'; ${again(step)}`];
        await host.start({ runId, argv, cwd: "~", guard });
        return runId;
      };
      const visit = 'echo "gone$i" >"$d/reader"';
      const runs = [
        await start("busy", visit, { aloneSteps: 10 }),
        await start(done, visit, { idleSteps: 10 }),
        await start(done, `echo '${done}'`, { idleSteps: 10 }),
      ];
      const cut = await start(done, `echo '${done}'`, { aloneSteps: 10 });
      for (const runId of [...runs, cut]) {
        await exited(runId, "the close", 30_000);
        expect(await host.inspect(runId)).toMatchObject({ exitCode: 143, reason: "idle" });
        const { lines, attachment } = await collect(runId);
        await attachment.done;
        expect(lines.some((line) => line.text === "over")).toBe(runId !== cut);
      }
    },
    LONG,
  );

  test.concurrent(
    "an empty reader file is no reader, and a reason that is already there stays",
    async () => {
      const guard = { stepSeconds: 0.2, idleSteps: 1000, aloneSteps: 15 };
      const runId = newRunId();
      const files = `: >"${folder(runId)}/reader"; echo stopped >"${folder(runId)}/reason"`;
      await host.start({ runId, argv: ["sh", "-c", `${files}; exec cat`], cwd: "~", guard });
      await exited(runId, "the close");
      expect(await host.inspect(runId)).toMatchObject({ exitCode: 143, reason: "stopped" });
    },
    LONG,
  );

  test.concurrent(
    "a reader that comes while the guard reads the output keeps claude open",
    async () => {
      const runId = newRunId();
      const tools = `/tmp/apex-${runId}`;
      const grep = `#!/bin/sh
case "$*" in *CronCreate*) echo look >>"${tools}/looks"; [ -e "${tools}/came" ] || { echo came >"${tools}/came"; echo gone >"${folder(runId)}/reader"; } ;; esac
exec /usr/bin/grep "$@"`;
      await connection.exec(
        `mkdir "${tools}" && printf '%s\\n' ${shQuote(grep)} >"${tools}/grep" && chmod +x "${tools}/grep"`,
      );
      try {
        await host.start({
          runId,
          argv: talker(done),
          cwd: "~",
          env: { PATH: `${tools}:/usr/local/bin:/usr/bin:/bin` },
          guard: { stepSeconds: 0.2, idleSteps: 3, aloneSteps: 1000 },
        });
        await exited(runId, "the close after the visit");
        expect((await connection.exec(`cat "${tools}/looks"`)).stdout).toBe("look\nlook\n");
      } finally {
        await connection.exec(`rm -rf "${tools}"`);
      }
    },
    LONG,
  );

  test.concurrent(
    "a guard that cannot start a process for a while comes back, and ends with its run",
    async () => {
      const short = await startGuarded(talker(done), { stepSeconds: 0.2, idleSteps: 11, aloneSteps: 1000 });
      const long = await startGuarded(talker(done), { stepSeconds: 0.5, idleSteps: 8462, aloneSteps: 9000 });
      const limit = (runId: string, soft: number): Promise<unknown> =>
        connection.exec(
          `for p in $(pgrep -f "runs/${runId}/wrapper"); do [ "$p" = "$(cat "${folder(runId)}/pid")" ] || prlimit --nproc=${soft}:1000 --pid "$p"; done`,
        );
      await Promise.all([limit(short, 1), limit(long, 1)]);
      await waitFor(async () => (await processCount("sleep (2.2|4231)$")) === 2, 5000, "two guards at rest");
      await limit(short, 1000);
      await exited(short, "the close after the shortage");
      expect(await host.inspect(short)).toMatchObject({ exitCode: 143, reason: "idle" });
      expect(await host.stop(long, "stopped", 2000)).toMatchObject({ exitCode: 143, reason: "stopped" });
      await waitFor(async () => (await processCount("sleep 4231$")) === 0, 2000, "no sleep left");
      for (const runId of [short, long]) {
        await waitFor(async () => (await processCount(`runs/${runId}`)) === 0, 2000, "no process left");
      }
    },
    LONG,
  );

  test(
    "the guard ends with its run and leaves exit code and reason alone",
    async () => {
      const guard = (stepSeconds: number) => ({ stepSeconds, idleSteps: 30, aloneSteps: 1440 });
      const own = await startGuarded(["sh", "-c", "sleep 0.5; exit 3"], guard(4211));
      const stopped = await startGuarded(["cat"], guard(4212));
      const deaf = await startGuarded(["sh", "-c", "trap '' TERM; while :; do sleep 1; done"], guard(4213));
      await waitFor(async () => (await processCount("sleep 421[123]")) === 3, 5000, "three guards");
      await exited(own, "the run that ends by itself");
      expect(await host.inspect(own)).toMatchObject({ exitCode: 3, reason: null });
      expect(await host.stop(stopped, "stopped", 2000)).toMatchObject({ exitCode: 143, reason: "stopped" });
      expect(await host.stop(deaf, "stopped", 300)).toMatchObject({ exitCode: 137, reason: "killed" });
      await waitFor(async () => (await processCount("sleep 421[123]")) === 0, 2000, "no sleep left");
      for (const runId of [own, stopped, deaf]) {
        await waitFor(async () => (await processCount(`runs/${runId}`)) === 0, 2000, "no process left");
        expect(await host.forget(runId)).toBe(true);
      }
    },
    LONG,
  );

  test("refuses bad ids and offsets before contacting the machine", async () => {
    await expect(host.inspect("../etc")).rejects.toThrow("invalid run id");
    await expect(host.attach("r_1", { out: -1, err: 0 }, () => {})).rejects.toThrow("invalid offset");
    expect(() => new RunHost(connection, "a/b")).toThrow("invalid hub id");
  });
});
