import { READ_FILE_SCRIPT, shQuote } from "@apex-hub/machine-scripts";
import {
  type ProcessExit,
  type RemoteProcess,
  SshError,
  type StreamHandlers,
  type Transport,
} from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { argumentsOf } from "@apex-hub/server-attachments/testing";

export const readsFile = (command: string | null): command is string =>
  command?.includes(shQuote(READ_FILE_SCRIPT)) === true;

export class DiskOfFiles {
  readonly files = new Map<string, Uint8Array>();
  readonly answers = new Map<string, string>();
  readonly asked: string[] = [];
  home = "/home/dev";
  delayMs = 0;
  sent = 0;
  running = 0;
  cutAt = Number.POSITIVE_INFINITY;
  silent = false;

  put(path: string, data: string | Uint8Array): void {
    this.files.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
  }

  async stream(command: string, handlers: StreamHandlers): Promise<RemoteProcess> {
    if (this.delayMs > 0) {
      await Bun.sleep(this.delayMs);
    }
    const [cwd = "", name = ""] = argumentsOf(command);
    const path = this.whole(name.startsWith("/") || name.startsWith("~") ? name : `${cwd}/${name}`);
    this.asked.push(path);
    this.running += 1;
    const data = this.files.get(path);
    let at = 0;
    let open = true;
    let settle: (exit: ProcessExit) => void = () => undefined;
    const done = new Promise<ProcessExit>((resolve) => {
      settle = resolve;
    });
    const leave = (exit: Partial<ProcessExit> = {}): void => {
      if (open) {
        open = false;
        this.running -= 1;
        settle({ code: 0, signal: null, lost: false, ...exit });
      }
    };
    const say = (word: string, size: number): void =>
      handlers.onStdout?.(Buffer.from(`Welcome\n\0/apex-file\0${[word, size, path].join("\0")}\0`));
    if (!this.silent) {
      if (data === undefined) {
        say(this.answers.get(path) ?? "missing", 0);
        leave();
      } else {
        say("ok", data.byteLength);
      }
    }
    return {
      done,
      write: async (text) => {
        if (!open || data === undefined) {
          throw new SshError("closed", "the remote process is gone");
        }
        const asked = typeof text === "string" ? text : new TextDecoder().decode(text);
        const count = Number(asked);
        if (asked.startsWith("+")) {
          at += count;
          return;
        }
        const part = data.subarray(at, Math.min(at + count, this.cutAt));
        at += part.byteLength;
        this.sent += part.byteLength;
        await Bun.sleep(0);
        if (part.byteLength > 0) {
          handlers.onStdout?.(part);
        }
        if (at >= this.cutAt) {
          leave({ code: null, lost: true });
        }
      },
      end: () => {
        setTimeout(() => leave(), 0);
      },
      signal: () => undefined,
      kill: async () => {
        leave({ code: null, signal: "KILL" });
        return done;
      },
      resize: () => undefined,
    };
  }

  readonly transport: Transport = stubTransport({
    stream: async (command, handlers) => {
      if (!readsFile(command)) {
        throw new Error("this disk only reads files");
      }
      return this.stream(command, handlers);
    },
  });

  private whole(path: string): string {
    const full = path === "~" || path.startsWith("~/") ? `${this.home}${path.slice(1)}` : path;
    return full.replaceAll("/./", "/");
  }
}

export function shellTransport(home: string): Transport {
  return stubTransport({
    stream: async (command, handlers) => {
      const child = Bun.spawn([Bun.which("sh") ?? "sh", "-c", 'eval "$APEX_TEST_COMMAND"'], {
        env: { ...process.env, HOME: home, APEX_TEST_COMMAND: command ?? "" },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
      });
      const read = (async () => {
        for await (const chunk of child.stdout) {
          handlers.onStdout?.(chunk);
        }
      })();
      const done = Promise.all([child.exited, read]).then(([code]) => ({ code, signal: null, lost: false }));
      return {
        done,
        write: async (data) => {
          child.stdin.write(data);
          await child.stdin.flush();
        },
        end: () => void child.stdin.end(),
        signal: () => child.kill(),
        kill: async () => {
          child.kill(9);
          return done;
        },
        resize: () => undefined,
      };
    },
  });
}
