import {
  ATTACH_SCRIPT,
  CLEAR_SCRIPT,
  EXIT,
  FORGET_SCRIPT,
  INSPECT_SCRIPT,
  isSafeId,
  LIST_SCRIPT,
  MAX_FRAME_BYTES,
  NAMES_LIMIT,
  NAMES_SCRIPT,
  remoteCommand,
  SEND_SCRIPT,
  START_SCRIPT,
  STOP_SCRIPT,
  type WrapperSpec,
  wrapperScript,
} from "@apex-hub/machine-scripts";
import type { ExecResult, RemoteProcess, Transport } from "@apex-hub/machine-ssh";
import { type HeldBytes, LineSplitter, MAX_LINE_BYTES, type RunLine } from "./lines";

export type RunState = "missing" | "starting" | "running" | "exited" | "lost";

export interface RunInfo {
  readonly runId: string;
  readonly state: RunState;
  readonly exitCode: number | null;
  readonly reason: string | null;
  readonly pid: number | null;
  readonly outSize: number;
  readonly errSize: number;
}

export interface RunOffsets {
  readonly out: number;
  readonly err: number;
}

export type RunErrorCode =
  | "invalid"
  | "missing_tools"
  | "setup_failed"
  | "run_missing"
  | "not_running"
  | "not_writable"
  | "still_running"
  | "start_timeout"
  | "write_lost"
  | "failed";

export class RunError extends Error {
  readonly code: RunErrorCode;

  constructor(code: RunErrorCode, message: string) {
    super(message);
    this.name = "RunError";
    this.code = code;
  }
}

export interface RunSpec extends WrapperSpec {
  readonly runId: string;
}

export type AttachEndKind = "ended" | "detached" | "replaced" | "lost" | "missing" | "failed";

export interface AttachEnd {
  readonly kind: AttachEndKind;
  readonly offsets: RunOffsets;
}

export interface Attachment {
  readonly done: Promise<AttachEnd>;
  offsets(): RunOffsets;
  received(): number;
  detach(): Promise<AttachEnd>;
}

export interface RunHostLimits {
  readonly held?: HeldBytes;
  readonly hold?: () => Promise<unknown> | null;
}

export interface RunWriter {
  readonly done: Promise<void>;
  send(line: string): Promise<void>;
  close(): Promise<void>;
}

const WRITER_READY_MS = 30_000;
const WRITER_REPLY_CHARS = 4096;
const ANSWER_BYTES = 64 * 1024;
const LIST_BYTES = 1024 * 1024;
const CLEAR_WAIT_MS = 60_000;
const CLEAR_GRACE_MS = 2000;
const CLEAR_ROUNDS = 40;
const STATES: ReadonlySet<string> = new Set(["missing", "starting", "running", "exited", "lost"]);

function isRunState(value: string): value is RunState {
  return STATES.has(value);
}

export function parseRunInfo(line: string): RunInfo {
  const fields = new Map<string, string>();
  for (const part of line.trim().split(/\s+/)) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      fields.set(part.slice(0, eq), part.slice(eq + 1));
    }
  }
  const runId = fields.get("run") ?? "";
  const state = fields.get("state") ?? "";
  if (!isSafeId(runId) || !isRunState(state)) {
    throw new RunError("failed", `cannot read run info: ${line.slice(0, 200)}`);
  }
  const number = (key: string): number | null => {
    const value = fields.get(key);
    return value === undefined || !/^\d+$/.test(value) ? null : Number(value);
  };
  const reason = fields.get("reason");
  return {
    runId,
    state,
    exitCode: number("exit"),
    reason: reason === undefined || reason === "-" || reason === "" ? null : reason,
    pid: number("pid"),
    outSize: number("out") ?? 0,
    errSize: number("err") ?? 0,
  };
}

const EXIT_CODES: ReadonlyMap<number, RunErrorCode> = new Map([
  [EXIT.badArguments, "invalid"],
  [EXIT.missingTools, "missing_tools"],
  [EXIT.setupFailed, "setup_failed"],
  [EXIT.runMissing, "run_missing"],
  [EXIT.notRunning, "not_running"],
  [EXIT.stillRunning, "still_running"],
  [EXIT.startTimeout, "start_timeout"],
]);

function failure(what: string, result: ExecResult): RunError {
  const code = result.code === null ? "failed" : (EXIT_CODES.get(result.code) ?? "failed");
  const detail = result.stderr.trim().slice(0, 300);
  return new RunError(
    code,
    `${what} failed (exit ${result.code ?? result.signal ?? "lost"})${detail ? `: ${detail}` : ""}`,
  );
}

export class RunHost {
  private readonly current: () => Transport;

  constructor(
    transport: Transport | (() => Transport),
    private readonly hubId: string,
    private readonly limits: RunHostLimits = {},
  ) {
    this.current = typeof transport === "function" ? transport : () => transport;
    if (!isSafeId(hubId)) {
      throw new RunError("invalid", `invalid hub id "${hubId}"`);
    }
  }

  private get transport(): Transport {
    return this.current();
  }

  private check(runId: string): void {
    if (!isSafeId(runId)) {
      throw new RunError("invalid", `invalid run id "${runId}"`);
    }
  }

  private async run(
    what: string,
    script: string,
    args: readonly string[],
    timeoutMs = 30_000,
    maxOutputBytes = ANSWER_BYTES,
  ): Promise<string> {
    const result = await this.transport.exec(remoteCommand(script, [this.hubId, ...args]), {
      timeoutMs,
      maxOutputBytes,
    });
    if (result.code !== 0) {
      throw failure(what, result);
    }
    return result.stdout;
  }

  async start(spec: RunSpec): Promise<{ readonly pid: number; readonly existing: boolean }> {
    this.check(spec.runId);
    const wrapper = wrapperScript(spec);
    const out = (await this.run("start", START_SCRIPT, [spec.runId, wrapper])).trim();
    const match = /^(started|existing) (\d+)$/.exec(out);
    if (match === null || match[2] === undefined) {
      throw new RunError("failed", `unexpected start answer: ${out.slice(0, 200)}`);
    }
    return { pid: Number(match[2]), existing: match[1] === "existing" };
  }

  async inspect(runId: string): Promise<RunInfo> {
    this.check(runId);
    return parseRunInfo(await this.run("inspect", INSPECT_SCRIPT, [runId]));
  }

  async list(): Promise<RunInfo[]> {
    const out = await this.run("list", LIST_SCRIPT, [], 30_000, LIST_BYTES);
    return out
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map(parseRunInfo);
  }

  async stop(runId: string, reason: "stopped" | "idle", graceMs: number): Promise<RunInfo> {
    this.check(runId);
    const tenths = Math.max(0, Math.ceil(graceMs / 100));
    await this.run("stop", STOP_SCRIPT, [runId, reason, String(tenths)], graceMs + 15_000);
    return this.inspect(runId);
  }

  async forget(runId: string): Promise<boolean> {
    this.check(runId);
    try {
      await this.run("forget", FORGET_SCRIPT, [runId]);
      return true;
    } catch (error) {
      if (error instanceof RunError && error.code === "still_running") {
        return false;
      }
      throw error;
    }
  }

  async clear(inUse: (runId: string) => boolean): Promise<void> {
    for (let round = 0; round < CLEAR_ROUNDS; round += 1) {
      const names = (await this.run("names", NAMES_SCRIPT, [])).split("\n").filter(isSafeId);
      const old = new Set(names.filter((runId) => !inUse(runId)));
      if (old.size === 0) {
        return;
      }
      const left = await this.run("clear", CLEAR_SCRIPT, [...old], CLEAR_WAIT_MS);
      for (const runId of left.split("\n").filter((name) => old.has(name))) {
        await this.stop(runId, "stopped", CLEAR_GRACE_MS);
        if (!(await this.forget(runId))) {
          throw new RunError("still_running", `run ${runId} could not be ended`);
        }
      }
      if (names.length < NAMES_LIMIT) {
        return;
      }
    }
  }

  async attach(
    runId: string,
    offsets: RunOffsets,
    onLines: (lines: readonly RunLine[]) => void,
  ): Promise<Attachment> {
    this.check(runId);
    for (const value of [offsets.out, offsets.err]) {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new RunError("invalid", `invalid offset ${value}`);
      }
    }
    const out = new LineSplitter("out", offsets.out, onLines, MAX_LINE_BYTES, this.limits.held);
    const err = new LineSplitter("err", offsets.err, onLines, MAX_LINE_BYTES, this.limits.held);
    let detaching = false;
    const process = await this.transport.stream(
      remoteCommand(ATTACH_SCRIPT, [this.hubId, runId, String(offsets.out), String(offsets.err)]),
      {
        onStdout: (chunk) => out.push(chunk),
        onStderr: (chunk) => err.push(chunk),
        ...(this.limits.hold === undefined ? {} : { hold: this.limits.hold }),
      },
    );
    process.end();
    const flushed = (): boolean => {
      try {
        out.flush();
        err.flush();
        return true;
      } catch {
        return false;
      }
    };
    const current = (): RunOffsets => ({ out: out.position, err: err.position });
    const ending = process.done.then((exit): AttachEnd => {
      if (detaching) {
        return { kind: "detached", offsets: current() };
      }
      if (exit.lost) {
        return { kind: "lost", offsets: current() };
      }
      if (exit.code === EXIT.runMissing) {
        return { kind: "missing", offsets: current() };
      }
      if (exit.code === EXIT.superseded) {
        return { kind: "replaced", offsets: current() };
      }
      if (exit.code !== 0) {
        return { kind: "failed", offsets: current() };
      }
      return { kind: flushed() ? "ended" : "lost", offsets: current() };
    });
    const done = ending.finally(() => {
      out.release();
      err.release();
    });
    return {
      done,
      offsets: current,
      received: () => out.received,
      async detach() {
        detaching = true;
        await process.kill();
        return done;
      },
    };
  }

  async writer(runId: string): Promise<RunWriter> {
    this.check(runId);
    let buffered = "";
    let ready: (() => void) | null = null;
    const acks: ((length: number) => void)[] = [];
    let failed: RunError | null = null;
    let abandon = (): void => undefined;
    const readyPromise = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const process: RemoteProcess = await this.transport.stream(
      remoteCommand(SEND_SCRIPT, [this.hubId, runId]),
      {
        onStdout: (chunk) => {
          if (failed !== null) {
            return;
          }
          buffered += Buffer.from(chunk).toString("utf8");
          let newline = buffered.indexOf("\n");
          while (newline !== -1) {
            const line = buffered.slice(0, newline);
            buffered = buffered.slice(newline + 1);
            if (line === "ready") {
              ready?.();
              ready = null;
            } else if (line.startsWith("ok ")) {
              acks.shift()?.(Number(line.slice(3)));
            }
            newline = buffered.indexOf("\n");
          }
          if (buffered.length > WRITER_REPLY_CHARS) {
            buffered = "";
            failed = new RunError(
              "write_lost",
              `the writer for run ${runId} sent an answer that is too long`,
            );
            abandon();
          }
        },
      },
    );
    let slow: ReturnType<typeof setTimeout> | undefined;
    abandon = () => void process.kill();
    if (failed !== null) {
      abandon();
    }
    const done = process.done.then((exit) => {
      failed =
        exit.code === EXIT.notRunning
          ? new RunError("not_running", `run ${runId} is not running`)
          : exit.code === EXIT.runMissing
            ? new RunError("run_missing", `run ${runId} does not exist`)
            : new RunError("write_lost", `the writer for run ${runId} closed`);
      for (const ack of acks.splice(0)) {
        ack(-1);
      }
      ready?.();
      ready = null;
    });
    const tooSlow = new Promise<void>((resolve) => {
      slow = setTimeout(() => {
        failed ??= new RunError("write_lost", `the writer for run ${runId} was not ready in time`);
        void process.kill();
        resolve();
      }, WRITER_READY_MS);
    });
    await Promise.race([readyPromise, done, tooSlow]);
    clearTimeout(slow);
    if (failed !== null) {
      throw failed;
    }
    let chain: Promise<void> = Promise.resolve();
    const sendOne = async (line: string): Promise<void> => {
      if (failed !== null) {
        throw failed;
      }
      const payload = Buffer.from(`${line}\n`, "utf8");
      const acked = new Promise<number>((resolve) => acks.push(resolve));
      await process
        .write(Buffer.concat([Buffer.from(`${payload.length}\n`), payload]))
        .catch(() => undefined);
      const length = await acked;
      if (length !== payload.length) {
        throw failed ?? new RunError("write_lost", `the writer for run ${runId} lost a line`);
      }
    };
    return {
      done,
      send(line) {
        if (line.includes("\n") || line.includes("\r")) {
          return Promise.reject(new RunError("invalid", "a line cannot contain a line break"));
        }
        if (Buffer.byteLength(line, "utf8") + 1 > MAX_FRAME_BYTES) {
          return Promise.reject(new RunError("invalid", `a line cannot pass ${MAX_FRAME_BYTES} bytes`));
        }
        const next = chain.then(() => sendOne(line));
        chain = next.catch(() => undefined);
        return next;
      },
      async close() {
        process.end();
        await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 3000))]);
        await process.kill();
      },
    };
  }
}
