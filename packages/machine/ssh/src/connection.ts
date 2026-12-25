import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import type { Duplex } from "node:stream";
import type { Client, ClientChannel, SFTPWrapper } from "ssh2";
import { opensshDefaults } from "./algorithms";
import { type CommandRunner, type JumpSpec, resolveTarget, type Target } from "./config";
import { errorText, SshError } from "./errors";
import type { PinLookup } from "./hostkey";
import { type Link, openLink } from "./link";
import {
  captureChannel,
  createRemoteProcess,
  type ExecResult,
  type OpenedChannel,
  Pacer,
  type RemoteProcess,
  type StreamHandlers,
} from "./process";
import { createSftpSession, type SftpSession } from "./sftp";
import type { Transport } from "./transport";

export interface ConnectionOptions {
  readonly alias: string;
  readonly configPath: string;
  readonly pins: PinLookup;
  readonly user?: string;
  readonly identityFile?: string;
  readonly jumpIdentityFile?: string;
  readonly sessionsPerLink?: number;
  readonly keepaliveIntervalMs?: number;
  readonly keepaliveCountMax?: number;
  readonly readyTimeoutMs?: number;
  readonly channelTimeoutMs?: number;
  readonly reconnect?: boolean;
  readonly backoffBaseMs?: number;
  readonly backoffMaxMs?: number;
  readonly run?: CommandRunner;
  readonly random?: () => number;
  readonly now?: () => number;
}

export type ConnectionState = "idle" | "connecting" | "ready" | "down" | "failed" | "closed";

export interface PtyOptions {
  readonly cols: number;
  readonly rows: number;
  readonly term?: string;
}

export interface StreamOptions {
  readonly pty?: PtyOptions;
}

export interface ExecOptions {
  readonly stdin?: string | Uint8Array;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly onStart?: () => void;
}

interface Listeners {
  up: Set<() => void>;
  down: Set<(error: SshError) => void>;
  state: Set<(state: ConnectionState) => void>;
}

interface Slot {
  readonly link: Link;
  sessions: number;
  limit: number;
  dead: boolean;
}

export const DEFAULT_SESSIONS_PER_LINK = 8;
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const REFUSED = /open failure|open failed|administratively prohibited|resource shortage/i;
const STALE = /not connected/i;

export function backoffDelay(attempt: number, baseMs: number, maxMs: number, random: () => number): number {
  const raw = Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 30));
  return Math.round(raw * (0.8 + 0.4 * random()));
}

function toSshError(error: unknown): SshError {
  return error instanceof SshError ? error : new SshError("unreachable", errorText(error), { cause: error });
}

function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? `${homedir()}${path.slice(1)}` : path;
}

export function withDeadline<T>(
  timeoutMs: number,
  open: (opened: (value: T) => void, refused: (error: unknown) => void) => void,
  discard: (value: T) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new SshError("timeout", `the machine did not open a channel in ${timeoutMs} ms`));
    }, timeoutMs);
    const refused = (error: unknown): void => {
      clearTimeout(timer);
      reject(error);
    };
    try {
      open((value) => {
        clearTimeout(timer);
        if (late) {
          discard(value);
        } else {
          resolve(value);
        }
      }, refused);
    } catch (error) {
      refused(error);
    }
  });
}

function openChannel(
  client: Client,
  command: string | null,
  pty: PtyOptions | undefined,
  timeoutMs: number,
): Promise<OpenedChannel> {
  return withDeadline<OpenedChannel>(
    timeoutMs,
    (opened, refused) => {
      const done = (error: Error | undefined, channel: ClientChannel): void => {
        if (error) {
          refused(error);
        } else {
          opened(captureChannel(channel));
        }
      };
      const ptyOptions =
        pty === undefined
          ? undefined
          : { term: pty.term ?? "xterm-256color", cols: pty.cols, rows: pty.rows, width: 0, height: 0 };
      if (command === null) {
        client.shell(ptyOptions ?? false, done);
      } else if (ptyOptions === undefined) {
        client.exec(command, done);
      } else {
        client.exec(command, { pty: ptyOptions }, done);
      }
    },
    ({ channel }) => channel.close(),
  );
}

function openSftp(client: Client, timeoutMs: number): Promise<SFTPWrapper> {
  return withDeadline<SFTPWrapper>(
    timeoutMs,
    (opened, refused) => {
      client.sftp((error, sftp) => (error ? refused(error) : opened(sftp)));
    },
    (sftp) => sftp.end(),
  );
}

export class MachineConnection implements Transport {
  private readonly options: ConnectionOptions;
  private currentState: ConnectionState = "idle";
  private readonly slots: Slot[] = [];
  private opening: Promise<Slot> | null = null;
  private lastError: SshError | null = null;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private nextAttemptAt = 0;
  private readonly keys = new Map<string, Promise<Buffer>>();
  private readonly pacer = new Pacer();
  private readonly listeners: Listeners = { up: new Set(), down: new Set(), state: new Set() };

  constructor(options: ConnectionOptions) {
    this.options = options;
  }

  get state(): ConnectionState {
    return this.currentState;
  }

  get error(): SshError | null {
    return this.lastError;
  }

  get linkCount(): number {
    return this.live().length;
  }

  get sessionCount(): number {
    return this.live().reduce((sum, slot) => sum + slot.sessions, 0);
  }

  onUp(fn: () => void): () => void {
    this.listeners.up.add(fn);
    return () => this.listeners.up.delete(fn);
  }

  onDown(fn: (error: SshError) => void): () => void {
    this.listeners.down.add(fn);
    return () => this.listeners.down.delete(fn);
  }

  onState(fn: (state: ConnectionState) => void): () => void {
    this.listeners.state.add(fn);
    return () => this.listeners.state.delete(fn);
  }

  async connect(): Promise<void> {
    this.assertOpen();
    if (this.live().length > 0) {
      return;
    }
    await this.openSlot(true);
  }

  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const out: Uint8Array[] = [];
    const err: Uint8Array[] = [];
    const limit = options.maxOutputBytes ?? 16 * 1024 * 1024;
    let size = 0;
    let tooLarge = false;
    let running: RemoteProcess | null = null;
    const keep =
      (list: Uint8Array[]) =>
      (chunk: Uint8Array): void => {
        size += chunk.byteLength;
        if (size > limit) {
          if (!tooLarge) {
            tooLarge = true;
            void running?.kill();
          }
          return;
        }
        list.push(chunk);
      };
    const process = await this.stream(command, { onStdout: keep(out), onStderr: keep(err) });
    running = process;
    options.onStart?.();
    if (tooLarge) {
      void process.kill();
    }
    let timedOut = false;
    const timer =
      options.timeoutMs === undefined
        ? null
        : setTimeout(() => {
            timedOut = true;
            void process.kill();
          }, options.timeoutMs);
    try {
      if (options.stdin !== undefined) {
        await process.write(options.stdin).catch(() => undefined);
      }
      process.end();
      const exit = await process.done;
      if (timedOut) {
        throw new SshError("timeout", `command did not finish in ${options.timeoutMs} ms`);
      }
      if (tooLarge) {
        throw new SshError("invalid", `command output passed ${limit} bytes`);
      }
      const decode = (list: Uint8Array[]): string => Buffer.concat(list).toString("utf8");
      return { ...exit, stdout: decode(out), stderr: decode(err) };
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  async stream(
    command: string | null,
    handlers: StreamHandlers,
    options: StreamOptions = {},
  ): Promise<RemoteProcess> {
    if (command === null && options.pty === undefined) {
      throw new SshError("invalid", "a shell without a command needs a PTY");
    }
    const { value: channel, release } = await this.withSession((client) =>
      openChannel(client, command, options.pty, this.channelTimeoutMs),
    );
    return createRemoteProcess(channel, handlers, options.pty !== undefined, release, this.pacer);
  }

  async forward(port: number, host = "127.0.0.1"): Promise<Duplex> {
    if (!LOOPBACK.has(host)) {
      throw new SshError("invalid", `forwarding is limited to loopback addresses, not ${host}`);
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new SshError("invalid", `invalid port ${port}`);
    }
    const slot = this.live()[0] ?? (await this.openSlot());
    return withDeadline<Duplex>(
      this.channelTimeoutMs,
      (opened, refused) => {
        slot.link.client.forwardOut("127.0.0.1", 0, host, port, (error, stream) =>
          error ? refused(error) : opened(stream),
        );
      },
      (stream) => stream.destroy(),
    ).catch((error: unknown) => {
      throw error instanceof SshError
        ? error
        : new SshError("channel_failed", `cannot open ${host}:${port} on the machine: ${errorText(error)}`, {
            cause: error,
          });
    });
  }

  async sftp(): Promise<SftpSession> {
    const { value, release } = await this.withSession((client) => openSftp(client, this.channelTimeoutMs));
    return createSftpSession(value, release);
  }

  async close(): Promise<void> {
    if (this.currentState === "closed") {
      return;
    }
    this.clearRetry();
    this.setState("closed");
    const slots = this.slots.splice(0);
    await Promise.all(slots.map((slot) => slot.link.close().catch(() => undefined)));
  }

  private get channelTimeoutMs(): number {
    return this.options.channelTimeoutMs ?? 20_000;
  }

  private assertOpen(): void {
    if (this.currentState === "closed") {
      throw new SshError("closed", "the connection was closed");
    }
  }

  private live(): Slot[] {
    return this.slots.filter((slot) => !slot.dead);
  }

  private setState(state: ConnectionState): void {
    if (this.currentState === state) {
      return;
    }
    this.currentState = state;
    for (const fn of this.listeners.state) {
      fn(state);
    }
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private markDown(error: SshError): void {
    if (this.currentState === "closed") {
      return;
    }
    const wasUp = this.currentState === "ready";
    this.lastError = error;
    this.setState(error.permanent ? "failed" : "down");
    if (wasUp || error.permanent) {
      for (const fn of this.listeners.down) {
        fn(error);
      }
    }
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    this.clearRetry();
    if (this.currentState !== "down" || this.options.reconnect === false) {
      return;
    }
    const delay = backoffDelay(
      this.attempt,
      this.options.backoffBaseMs ?? 1000,
      this.options.backoffMaxMs ?? 30_000,
      this.options.random ?? Math.random,
    );
    this.attempt += 1;
    this.nextAttemptAt = this.now() + delay;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.openSlot(true).catch(() => undefined);
    }, delay);
  }

  private dropStale(slot: Slot): void {
    slot.dead = true;
    const index = this.slots.indexOf(slot);
    if (index !== -1) {
      this.slots.splice(index, 1);
    }
    void slot.link.close().catch(() => undefined);
  }

  private onSlotClosed(slot: Slot): void {
    slot.dead = true;
    const index = this.slots.indexOf(slot);
    if (index !== -1) {
      this.slots.splice(index, 1);
    }
    if (this.live().length === 0 && this.currentState === "ready") {
      this.attempt = 0;
      this.markDown(new SshError("closed", `the connection to ${this.options.alias} was lost`));
    }
  }

  private readKey(target: Target, final: boolean): Promise<Buffer> {
    const chosen = final
      ? this.options.identityFile
      : (this.options.jumpIdentityFile ?? this.options.identityFile);
    const candidates = chosen === undefined ? target.identityFiles.map(expandHome) : [chosen];
    const key = candidates.join("\n");
    let pending = this.keys.get(key);
    if (pending === undefined) {
      pending = (async () => {
        for (const path of candidates) {
          try {
            return await readFile(path);
          } catch {}
        }
        throw new SshError("config", `no readable identity file for ${target.alias}`);
      })();
      pending.catch(() => this.keys.delete(key));
      this.keys.set(key, pending);
    }
    return pending;
  }

  private async dial(): Promise<Link> {
    const { configPath, run } = this.options;
    const target = await resolveTarget(this.options.alias, {
      configPath,
      ...(this.options.user === undefined ? {} : { user: this.options.user }),
      ...(run === undefined ? {} : { run }),
    });
    const defaults = await opensshDefaults(run);
    return openLink({
      target,
      pins: this.options.pins,
      resolveHop: (spec: JumpSpec) =>
        resolveTarget(spec.host, {
          configPath,
          ...(spec.user === null ? {} : { user: spec.user }),
          ...(spec.port === null ? {} : { port: spec.port }),
          ...(run === undefined ? {} : { run }),
        }),
      readKey: (t) => this.readKey(t, t === target),
      defaults,
      readyTimeoutMs: this.options.readyTimeoutMs ?? 20_000,
      keepaliveIntervalMs: this.options.keepaliveIntervalMs ?? 5000,
      keepaliveCountMax: this.options.keepaliveCountMax ?? 3,
    });
  }

  private openSlot(explicit = false): Promise<Slot> {
    if (this.opening !== null) {
      return this.opening;
    }
    if (this.currentState === "closed") {
      return Promise.reject(new SshError("closed", "the connection was closed"));
    }
    if (!explicit && this.lastError !== null) {
      if (this.currentState === "failed") {
        return Promise.reject(this.lastError);
      }
      if (this.currentState === "down" && this.now() < this.nextAttemptAt) {
        return Promise.reject(this.lastError);
      }
    }
    const firstLink = this.live().length === 0;
    if (firstLink) {
      this.setState("connecting");
    }
    const opening = (async (): Promise<Slot> => {
      try {
        const link = await this.dial();
        if (this.currentState === "closed") {
          await link.close();
          throw new SshError("closed", "the connection was closed");
        }
        const slot: Slot = {
          link,
          sessions: 0,
          limit: this.options.sessionsPerLink ?? DEFAULT_SESSIONS_PER_LINK,
          dead: false,
        };
        this.slots.push(slot);
        void link.closed.then(() => this.onSlotClosed(slot));
        this.attempt = 0;
        this.lastError = null;
        this.clearRetry();
        if (this.currentState !== "ready") {
          this.setState("ready");
          for (const fn of this.listeners.up) {
            fn();
          }
        }
        return slot;
      } catch (error) {
        const failure = toSshError(error);
        if (this.live().length === 0) {
          this.markDown(failure);
        }
        throw failure;
      }
    })();
    this.opening = opening;
    const clear = (): void => {
      if (this.opening === opening) {
        this.opening = null;
      }
    };
    opening.then(clear, clear);
    return opening;
  }

  private async acquire(): Promise<Slot> {
    for (;;) {
      this.assertOpen();
      const slot = this.live().find((candidate) => candidate.sessions < candidate.limit);
      if (slot !== undefined) {
        slot.sessions += 1;
        return slot;
      }
      await this.openSlot();
    }
  }

  private release(slot: Slot): void {
    slot.sessions = Math.max(0, slot.sessions - 1);
  }

  private async withSession<T>(
    open: (client: Client) => Promise<T>,
  ): Promise<{ value: T; release: () => void }> {
    for (let tries = 0; tries < 4; tries++) {
      const slot = await this.acquire();
      try {
        const value = await open(slot.link.client);
        let released = false;
        return {
          value,
          release: () => {
            if (!released) {
              released = true;
              this.release(slot);
            }
          },
        };
      } catch (error) {
        this.release(slot);
        if (!slot.dead && STALE.test(errorText(error))) {
          this.dropStale(slot);
          continue;
        }
        if (!slot.dead && REFUSED.test(errorText(error)) && slot.sessions > 0) {
          slot.limit = slot.sessions;
          continue;
        }
        throw error instanceof SshError
          ? error
          : new SshError("channel_failed", `cannot open a channel: ${errorText(error)}`, { cause: error });
      }
    }
    throw new SshError("channel_failed", "the machine keeps refusing new channels");
  }
}
