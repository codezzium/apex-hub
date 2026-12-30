import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFile, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { RunHost, type RunSpec } from "@apex-hub/machine-runs";
import { hopKey, MachineConnection, type PinnedKey } from "@apex-hub/machine-ssh";
import { type ClaudeLaunch, ClaudeRun } from "./claude";
import { MemoryRunStore } from "./testing";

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
const FAKE_DIR = join(import.meta.dir, "../../../../tools/fake-claude/src");

function open(e: TestEnv): MachineConnection {
  return new MachineConnection({
    alias: "m1",
    configPath: e.configPath,
    identityFile: e.identityFile,
    pins: (hop) => e.pins[hopKey(hop)] ?? [],
  });
}

async function until(check: () => boolean, what: string, ms = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await Bun.sleep(20);
  }
}

class ShortGuardHost extends RunHost {
  override start(spec: RunSpec) {
    return super.start({ ...spec, guard: { stepSeconds: 0.2, idleSteps: 5, aloneSteps: 1000 } });
  }
}

describe.skipIf(env === null)("claude runs over SSH with the fake claude", () => {
  const e = env as TestEnv;
  let connection: MachineConnection;
  let host: RunHost;
  let fakeMain = "";

  beforeAll(async () => {
    connection = open(e);
    host = new RunHost(connection, hubId);
    const home = (await connection.exec('printf %s "$HOME"')).stdout;
    const dir = `${home}/apex-fake-${hubId}`;
    await connection.exec(`mkdir -p '${dir}'`);
    const sftp = await connection.sftp();
    for (const file of (await readdir(FAKE_DIR)).filter((name) => name.endsWith(".ts"))) {
      await sftp.writeFile(`${dir}/${file}`, await readFile(join(FAKE_DIR, file)));
    }
    await sftp.close();
    fakeMain = `${dir}/main.ts`;
  });

  afterAll(async () => {
    await connection
      .exec(`rm -rf "$HOME/.local/state/apex-hub/${hubId}" "$HOME/apex-fake-${hubId}"`)
      .catch(() => undefined);
    await connection.close();
    await appendFile(e.marker, "server-runs\n");
  });

  const launch = (overrides: Partial<ClaudeLaunch> = {}): ClaudeLaunch => ({
    runId: `r_${randomBytes(6).toString("hex")}`,
    claudeSessionId: randomUUID(),
    resume: false,
    cwd: "~",
    permissionMode: "default",
    command: ["bun", fakeMain],
    env: { FAKE_CLAUDE_TICK_MS: "50" },
    ...overrides,
  });

  test(
    "replies, asks for permission and stops a turn on interrupt",
    async () => {
      const store = new MemoryRunStore();
      const run = new ClaudeRun(host, launch(), store);
      await run.start();
      await run.send("say SSH üzerinden merhaba", randomUUID());
      await until(() => store.texts().includes("SSH üzerinden merhaba"), "reply");
      await run.send("tool uname -a", randomUUID());
      await until(() => store.lines.some((l) => l.classified.controlRequest !== null), "permission request");
      const request = store.lines.find((l) => l.classified.controlRequest !== null)?.classified
        .controlRequest;
      await run.answer(request?.requestId ?? "", { allow: true, updatedInput: { command: "uname -a" } });
      await until(() => store.texts().includes("tool ran: uname -a"), "tool reply");
      await run.send("slow 400", randomUUID());
      await until(() => run.busy, "slow turn");
      const started = Date.now();
      await run.interrupt();
      await until(() => !run.busy, "interrupted");
      expect(Date.now() - started).toBeLessThan(1500);
      expect(store.pending()).toEqual([]);
      const info = await run.stop();
      expect(info).toMatchObject({ state: "exited", reason: "stopped" });
    },
    LONG,
  );

  test(
    "a turn finishes while the hub is away and the hub catches up exactly",
    async () => {
      const spec = launch();
      const store = new MemoryRunStore();
      const firstConnection = open(e);
      const first = new ClaudeRun(new RunHost(firstConnection, hubId), spec, store);
      await first.start();
      await first.send("slow 20", randomUUID());
      await until(() => first.busy, "turn start");
      await firstConnection.close();
      await Bun.sleep(1800);
      const secondConnection = open(e);
      try {
        const second = new ClaudeRun(new RunHost(secondConnection, hubId), spec, store);
        await second.connect();
        await until(() => store.texts().includes("slow done 20"), "caught up result");
        const results = store.lines.filter((l) => l.classified.isResult);
        expect(results).toHaveLength(1);
        const printed = store.lines.filter(({ line }) => line.stream === "out");
        const gaps = printed.slice(1).flatMap(({ line }, index) => {
          const before = printed[index];
          const bytes = line.from - (before?.line.to ?? 0);
          return bytes === 0 ? [] : [{ after: before?.classified.subtype, forward: bytes > 0 }];
        });
        expect(gaps).toEqual([{ after: "init", forward: true }]);
        await second.send("recall", randomUUID());
        await until(() => store.texts().includes("you said: slow 20"), "recall");
        await second.stop();
      } finally {
        await secondConnection.close();
      }
    },
    LONG,
  );

  test(
    "a message that never reached claude is sent once after the hub reconnects",
    async () => {
      const spec = launch();
      const store = new MemoryRunStore();
      const run = new ClaudeRun(host, spec, store);
      await run.start();
      const uuid = randomUUID();
      store.enqueue({
        uuid,
        line: JSON.stringify({
          type: "user",
          message: { role: "user", content: [{ type: "text", text: "say lost on the way" }] },
          parent_tool_use_id: null,
          session_id: spec.claudeSessionId,
          uuid,
        }),
      });
      await run.close();
      const again = new ClaudeRun(host, spec, store);
      await again.connect();
      await until(() => store.texts().includes("lost on the way"), "resent reply");
      await Bun.sleep(300);
      expect(store.texts().filter((t) => t === "lost on the way")).toHaveLength(1);
      expect(store.pending()).toEqual([]);
      await again.stop();
    },
    LONG,
  );

  test(
    "a message with 10 MB of files inside reaches claude whole, with the person's text last",
    async () => {
      const store = new MemoryRunStore();
      const spec = launch();
      const run = new ClaudeRun(host, spec, store);
      await run.start();
      const uuid = randomUUID();
      const part = (type: string, media: string) => ({
        type,
        source: {
          type: "base64",
          media_type: media,
          data: randomBytes(5 * 1024 * 1024).toString("base64"),
        },
      });
      const content = [
        part("image", "image/png"),
        part("document", "application/pdf"),
        { type: "text", text: "büyük dosyalar" },
      ];
      store.enqueue({
        uuid,
        line: JSON.stringify({ type: "user", message: { role: "user", content }, uuid }),
      });
      await run.flush();
      await until(() => store.texts().length > 0, "the answer about the parts", 30_000);
      expect(store.texts()).toEqual([
        [
          "Claude got these parts, in this order:",
          "",
          "- **image** (image/png, 5120 KB)",
          "- **document** (application/pdf, 5120 KB)",
          "- **text** büyük dosyalar",
        ].join("\n"),
      ]);
      expect(store.pending()).toEqual([]);
      await run.stop();
    },
    LONG,
  );

  test(
    "stop interrupts a running turn first and a resumed run remembers",
    async () => {
      const spec = launch();
      const store = new MemoryRunStore();
      const run = new ClaudeRun(host, spec, store);
      await run.start();
      await run.send("say hatırla bunu", randomUUID());
      await until(() => store.texts().includes("hatırla bunu"), "first reply");
      await run.send("slow 400", randomUUID());
      await until(() => run.busy && !run.writing, "slow turn");
      const started = Date.now();
      const info = await run.stop("stopped", 3000);
      expect(Date.now() - started).toBeLessThan(4000);
      expect(info).toMatchObject({ state: "exited", reason: "stopped", exitCode: 143 });
      const lastResult = store.lines.filter((l) => l.classified.isResult).at(-1);
      expect(lastResult?.classified.json).toMatchObject({ terminal_reason: "aborted_streaming" });

      const resumedStore = new MemoryRunStore();
      const resumed = new ClaudeRun(
        host,
        launch({ claudeSessionId: spec.claudeSessionId, resume: true }),
        resumedStore,
      );
      await resumed.start();
      await resumed.send("recall", randomUUID());
      await until(() => resumedStore.texts().includes("you said: say hatırla bunu"), "resumed recall");
      await resumed.stop();
    },
    LONG,
  );

  test(
    "a claude the hub lost sight of closes as idle and goes on from there, a busy one waits for the hub",
    async () => {
      const guarded = new ShortGuardHost(connection, hubId);
      const spec = launch();
      const store = new MemoryRunStore();
      const run = new ClaudeRun(guarded, spec, store);
      await run.start();
      await run.send("say sessizce kapan", randomUUID());
      await until(() => store.texts().includes("sessizce kapan") && !run.busy, "first reply");
      const busy = await Promise.all(
        ["bgrun 100000", "loop look again", "tool uname -a"].map(async (text) => {
          const other = new ClaudeRun(guarded, launch(), new MemoryRunStore());
          await other.start();
          await other.send(text, randomUUID());
          return other;
        }),
      );
      await Bun.sleep(2000);
      expect((await host.inspect(spec.runId)).state).toBe("running");
      await Promise.all([run, ...busy].map((one) => one.close()));
      const started = Date.now();
      while ((await host.inspect(spec.runId)).state !== "exited") {
        expect(Date.now() - started).toBeLessThan(10_000);
        await Bun.sleep(100);
      }
      await Bun.sleep(500);
      for (const other of busy) {
        expect((await host.inspect(other.launch.runId)).state).toBe("running");
        await host.stop(other.launch.runId, "stopped", 1000);
      }

      let end = "";
      const back = new ClaudeRun(guarded, spec, store, { onAttachEnd: ({ kind }) => (end = kind) });
      expect(await back.connect()).toMatchObject({ state: "exited", reason: "idle" });
      await until(() => end !== "", "the end of the closed run");
      expect(end).toBe("ended");

      const resumedStore = new MemoryRunStore();
      const resumed = new ClaudeRun(
        host,
        launch({ claudeSessionId: spec.claudeSessionId, resume: true }),
        resumedStore,
      );
      await resumed.start();
      await resumed.send("recall", randomUUID());
      await until(() => resumedStore.texts().includes("you said: say sessizce kapan"), "resumed recall");
      await resumed.stop();
    },
    LONG,
  );

  test(
    "a claude the machine takes for gone is read but not written to, and is written to again when it is known",
    async () => {
      const spec = launch();
      const dir = `$HOME/.local/state/apex-hub/${hubId}/runs/${spec.runId}`;
      const store = new MemoryRunStore();
      let writers = 0;
      let end = "";
      const run = new ClaudeRun(host, spec, store, {
        onWriterEnd: () => {
          writers += 1;
        },
        onAttachEnd: ({ kind }) => {
          end = kind;
        },
      });
      await run.start();
      await run.send("say bir", randomUUID());
      await until(() => store.texts().includes("bir") && !run.busy, "first reply");

      await connection.exec(`kill -TERM "$(cat "${dir}/writer")"`);
      await until(() => writers === 1, "the end of the input channel");
      expect([run.attached, run.unwritable, end]).toEqual([true, false, ""]);
      await expect(run.send("say iki", randomUUID())).rejects.toMatchObject({ code: "write_lost" });

      const child = (
        await connection.exec(
          `cp "${dir}/boot" "${dir}/boot.kept"; echo other >"${dir}/boot"; cat "${dir}/child"`,
        )
      ).stdout.trim();
      expect((await host.inspect(spec.runId)).state).toBe("lost");
      await expect(run.connect()).rejects.toMatchObject({ code: "not_writable" });
      expect([run.attached, run.unwritable, end]).toEqual([true, true, ""]);

      await connection.exec(`mv "${dir}/boot.kept" "${dir}/boot"`);
      expect((await run.connect()).state).toBe("running");
      expect(run.unwritable).toBe(false);
      await until(() => store.texts().includes("iki") && !run.busy, "the reply to the message that waited");
      expect(store.texts().filter((text) => text === "iki")).toHaveLength(1);

      await connection.exec(`echo other >"${dir}/boot"`);
      await expect(run.connect()).rejects.toMatchObject({ code: "not_writable" });
      expect((await run.stop("stopped", 500)).state).toBe("exited");
      expect([run.attached, end]).toEqual([false, "ended"]);
      await connection.exec(`kill -KILL ${child}`);
    },
    LONG,
  );
});
