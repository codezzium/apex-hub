import type { ClassifiedLine } from "@apex-hub/core-transcript";
import {
  type AttachEnd,
  type Attachment,
  type HistorySpec,
  LineSplitter,
  RunError,
  type RunInfo,
  type RunLine,
  type RunOffsets,
  type RunSpec,
  type RunWriter,
} from "@apex-hub/machine-runs";
import { FAKE_DEFAULT_MODEL, FakeClaude } from "@apex-hub/tool-fake-claude";
import type { ClaudeRunStore, OutboxEntry, PartialText, RecordedLine, RunHostPort } from "./claude";

export { FAKE_MCP_SECRET } from "@apex-hub/tool-fake-claude";

const IN_TRANSCRIPT: ReadonlySet<unknown> = new Set(["assistant", "user"]);

export class MemoryRunStore implements ClaudeRunStore {
  readonly lines: { line: RunLine; classified: ClassifiedLine }[] = [];
  private readonly outbox = new Map<string, OutboxEntry>();
  private position: RunOffsets = { out: 0, err: 0 };

  offsets(): RunOffsets {
    return this.position;
  }

  record(lines: readonly RecordedLine[]): void {
    for (const { line, classified } of lines) {
      this.lines.push({ line, classified });
      this.passed(line);
    }
  }

  passed(line: RunLine): void {
    this.position =
      line.stream === "out" ? { ...this.position, out: line.to } : { ...this.position, err: line.to };
  }

  readonly partials: PartialText[] = [];

  enqueue(entry: OutboxEntry): boolean {
    const fresh = !this.outbox.has(entry.uuid);
    this.outbox.set(entry.uuid, entry);
    return fresh;
  }

  partial(delta: PartialText): void {
    this.partials.push(delta);
  }

  readonly sentUuids: string[] = [];

  sent(uuid: string): void {
    this.sentUuids.push(uuid);
  }

  acknowledge(uuids: readonly string[]): void {
    for (const uuid of uuids) {
      this.outbox.delete(uuid);
    }
  }

  pending(): readonly OutboxEntry[] {
    return [...this.outbox.values()];
  }

  texts(): string[] {
    return this.lines
      .map(({ classified }) => classified.json)
      .filter((json) => json?.type === "assistant")
      .map((json) => {
        const message = json?.message;
        const content =
          typeof message === "object" && message !== null ? Reflect.get(message, "content") : null;
        const first: unknown = Array.isArray(content) ? content[0] : null;
        const text = typeof first === "object" && first !== null ? Reflect.get(first, "text") : null;
        return typeof text === "string" ? text : "";
      });
  }
}

export interface MemoryRun {
  readonly fake: FakeClaude;
  readonly token: string | null;
  out: Buffer;
  err: Buffer;
  exitCode: number | null;
  reason: string | null;
  readonly listeners: Set<() => void>;
  readonly inputs: string[];
  readonly emit: (line: object) => void;
}

function modelsOption(models: readonly Record<string, unknown>[] | undefined): {
  readonly models?: readonly Record<string, unknown>[];
} {
  return models === undefined ? {} : { models };
}

function refusalOption(refusal: string | undefined): { readonly refusal?: string } {
  return refusal === undefined ? {} : { refusal };
}

export class MemoryHost implements RunHostPort {
  readonly runs = new Map<string, MemoryRun>();
  readonly calls: string[] = [];
  readonly argvs: (readonly string[])[] = [];
  readonly specs = new Map<string, RunSpec>();
  readonly probes: (readonly string[])[] = [];
  readonly folders = new Set<string>();
  readonly transcripts = new Map<string, readonly string[]>();
  private readonly histories = new Map<string, readonly string[]>();
  secrets: (path: string) => string | null = () => null;
  refusalFor: (token: string | null) => string | undefined = () => undefined;
  modelsFor: (token: string | null) => readonly Record<string, unknown>[] | undefined = () => undefined;
  unreachable = false;
  stopDelayMs = 0;
  now: () => number = () => 1_765_000_000_000;
  failNextSend = false;
  startGate: Promise<void> | null = null;
  failStarts = 0;
  refuseAfterMs = 0;
  readonly lost = new Set<string>();
  readonly stuck = new Set<string>();
  private counter = 0;

  constructor(private readonly tickMs: number = 5) {}

  async reach(): Promise<void> {
    if (this.failStarts > 0) {
      this.failStarts -= 1;
      throw new RunError("failed", "machine unreachable");
    }
  }

  async start(spec: RunSpec): Promise<{ readonly pid: number; readonly existing: boolean }> {
    if (this.startGate !== null) {
      await this.startGate;
    }
    if (this.runs.has(spec.runId)) {
      return { pid: 1, existing: true };
    }
    const flag = (name: string): string | undefined => {
      const index = spec.argv.indexOf(name);
      return index === -1 ? undefined : spec.argv[index + 1];
    };
    const tokenFile = spec.secretEnv?.CLAUDE_CODE_OAUTH_TOKEN;
    const token = tokenFile === undefined ? null : this.secrets(tokenFile);
    const sessionId = flag("--session-id") ?? flag("--resume") ?? "x";
    const refused = this.idRefusal(
      flag("--session-id"),
      spec.history === undefined ? flag("--resume") : undefined,
    );
    const failure =
      tokenFile !== undefined && token === null
        ? { exitCode: 92, reason: "secret" }
        : spec.history !== undefined && !this.takeHistory(sessionId, spec.history)
          ? { exitCode: 93, reason: "history" }
          : { exitCode: refused === null || this.refuseAfterMs > 0 ? null : 1, reason: null };
    const state: Omit<MemoryRun, "fake"> = {
      token,
      out: Buffer.alloc(0),
      err: Buffer.alloc(0),
      ...failure,
      listeners: new Set(),
      inputs: [],
      emit: (line) => {
        if (state.exitCode !== null) {
          return;
        }
        this.remember(sessionId, line);
        state.out = Buffer.concat([state.out, Buffer.from(`${JSON.stringify(line)}\n`)]);
        for (const listener of state.listeners) {
          listener();
        }
      },
    };
    const fake = new FakeClaude(
      {
        sessionId,
        model: flag("--model") ?? FAKE_DEFAULT_MODEL,
        permissionMode: flag("--permission-mode") ?? "default",
        history: [],
        now: () => this.now(),
        newId: () => {
          this.counter += 1;
          return `00000000-0000-4000-8000-${String(this.counter).padStart(12, "0")}`;
        },
        tickMs: this.tickMs,
        partial: spec.argv.includes("--include-partial-messages"),
        replay: spec.argv.includes("--replay-user-messages"),
        ...modelsOption(this.modelsFor(token)),
        ...refusalOption(this.refusalFor(token)),
      },
      {
        emit: (line) => state.emit(line),
        remember: () => undefined,
        fail: () => {
          state.exitCode = 1;
        },
      },
    );
    const run: MemoryRun = Object.assign(state, { fake });
    const refuse = (): void => {
      if (refused !== null) {
        run.out = Buffer.from(refused.out);
        run.err = Buffer.from(refused.err);
        run.exitCode ??= 1;
        for (const listener of [...run.listeners]) {
          listener();
        }
      }
    };
    if (refused !== null && this.refuseAfterMs > 0) {
      fake.input = () => undefined;
      setTimeout(refuse, this.refuseAfterMs);
    } else {
      refuse();
    }
    this.runs.set(spec.runId, run);
    this.specs.set(spec.runId, spec);
    this.folders.add(spec.runId);
    if (spec.runId.startsWith("p_")) {
      this.probes.push(spec.argv);
    } else {
      this.calls.push(`start ${spec.argv.slice(-2).join(" ")}`);
      this.argvs.push(spec.argv);
    }
    return { pid: 1, existing: false };
  }

  private idRefusal(
    own: string | undefined,
    resumed: string | undefined,
  ): { readonly out: string; readonly err: string } | null {
    if (own !== undefined && this.transcripts.has(own)) {
      return { out: "", err: `Error: Session ID ${own} is already in use.\n` };
    }
    if (resumed === undefined || (this.transcripts.get(resumed) ?? []).length > 0) {
      return null;
    }
    const said = `No conversation found with session ID: ${resumed}`;
    const result = { type: "result", subtype: "error_during_execution", is_error: true, errors: [said] };
    return { out: `${JSON.stringify(result)}\n`, err: `${said}\n` };
  }

  private remember(sessionId: string, line: object): void {
    const type: unknown = Reflect.get(line, "type");
    const started = type === "command_lifecycle" && Reflect.get(line, "state") === "started";
    const id: unknown = Reflect.get(line, started ? "command_uuid" : "uuid");
    if (typeof id === "string" && (started || IN_TRANSCRIPT.has(type))) {
      const before = this.transcripts.get(sessionId) ?? this.histories.get(sessionId) ?? [];
      this.transcripts.set(sessionId, [...before, id]);
    }
  }

  private takeHistory(sessionId: string, { transcripts, points }: HistorySpec): boolean {
    for (const point of points) {
      for (const transcript of transcripts) {
        const lines = this.transcripts.get(transcript) ?? [];
        if (lines.includes(point)) {
          this.histories.set(sessionId, lines.slice(0, lines.indexOf(point) + 1));
          return true;
        }
      }
    }
    return false;
  }

  async clear(inUse: (runId: string) => boolean): Promise<void> {
    await Bun.sleep(1);
    if (this.unreachable) {
      throw new RunError("failed", "machine unreachable");
    }
    for (const runId of [...this.folders].filter((name) => !inUse(name))) {
      if (this.runs.get(runId)?.exitCode === null) {
        await this.stop(runId, "stopped");
      }
      this.folders.delete(runId);
    }
  }

  async forget(runId: string): Promise<boolean> {
    this.folders.delete(runId);
    return this.runs.delete(runId);
  }

  lose(runId: string): void {
    const run = this.get(runId);
    this.lost.add(runId);
    run.exitCode = 137;
    for (const listener of [...run.listeners]) {
      listener();
    }
  }

  private get(runId: string): MemoryRun {
    const run = this.runs.get(runId);
    if (run === undefined) {
      throw new RunError("run_missing", runId);
    }
    return run;
  }

  async inspect(runId: string): Promise<RunInfo> {
    const run = this.runs.get(runId);
    return {
      runId,
      state: run === undefined ? "missing" : run.exitCode === null ? "running" : "exited",
      exitCode: run?.exitCode ?? null,
      reason: run?.reason ?? null,
      pid: 1,
      outSize: run?.out.length ?? 0,
      errSize: run?.err.length ?? 0,
    };
  }

  async attach(
    runId: string,
    offsets: RunOffsets,
    onLines: (lines: readonly RunLine[]) => void,
  ): Promise<Attachment> {
    const run = this.get(runId);
    const splitter = new LineSplitter("out", offsets.out, onLines);
    const words = new LineSplitter("err", offsets.err, onLines);
    let read = offsets.out;
    let heard = offsets.err;
    const position = (): RunOffsets => ({ out: splitter.position, err: words.position });
    let finish: (end: AttachEnd) => void = () => undefined;
    const done = new Promise<AttachEnd>((resolve) => {
      finish = resolve;
    });
    const pump = (): void => {
      if (run.out.length > read) {
        splitter.push(run.out.subarray(read));
        read = run.out.length;
      }
      if (run.err.length > heard) {
        words.push(run.err.subarray(heard));
        heard = run.err.length;
      }
      if (run.exitCode !== null) {
        run.listeners.delete(pump);
        finish({ kind: "ended", offsets: position() });
      }
    };
    run.listeners.add(pump);
    setTimeout(pump, 20);
    return {
      done,
      offsets: position,
      received: () => splitter.received,
      detach: async () => {
        run.listeners.delete(pump);
        finish({ kind: "detached", offsets: position() });
        return done;
      },
    };
  }

  async writer(runId: string): Promise<RunWriter> {
    const run = this.get(runId);
    let closed = false;
    return {
      done: new Promise(() => undefined),
      send: async (line) => {
        if (closed || run.exitCode !== null) {
          throw new RunError("write_lost", "closed");
        }
        if (this.failNextSend) {
          this.failNextSend = false;
          throw new RunError("write_lost", "the channel dropped");
        }
        run.inputs.push(line);
        setTimeout(() => run.fake.input(line), 0);
      },
      close: async () => {
        closed = true;
      },
    };
  }

  async stop(runId: string, reason: "stopped" | "idle"): Promise<RunInfo> {
    if (this.stopDelayMs > 0) {
      await Bun.sleep(this.stopDelayMs);
    }
    if (this.unreachable) {
      throw new RunError("failed", "machine unreachable");
    }
    if (this.stuck.has(runId) && reason === "stopped") {
      throw new RunError("still_running", "stop failed (exit 75)");
    }
    const run = this.get(runId);
    this.calls.push(`stop ${reason}`);
    run.exitCode = 143;
    run.reason = reason;
    for (const listener of run.listeners) {
      listener();
    }
    return this.inspect(runId);
  }
}
