import { FILE_EXIT, REMOVE_FILES_SCRIPT, shQuote } from "@apex-hub/machine-scripts";
import { type ProcessExit, SshError, type Transport } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";

export { FILE_EXIT };

const ARGUMENT = /'((?:[^']|'\\['\\]')*)'/g;

export function argumentsOf(command: string): string[] {
  const tail = command.slice(command.lastIndexOf(" apex ") + " apex ".length);
  return [...tail.matchAll(ARGUMENT)].map((match) => (match[1] ?? "").replace(/'\\(['\\])'/g, "$1"));
}

export class FileMachine {
  readonly files = new Map<string, Buffer>();
  readonly saves: string[] = [];
  readonly removals: string[] = [];
  readonly cut: string[] = [];
  home = "/home/dev";
  offline = false;
  exitCode: number | null = null;
  exitCodeFor: (name: string) => number | null = () => null;
  delayMs = 0;
  gate: Promise<void> | null = null;
  onChunk: () => void = () => undefined;

  readonly transport: Transport = stubTransport({
    connect: async () => this.reach(),
    exec: async (command) => {
      this.reach();
      if (!this.takes(command)) {
        throw new Error("the file machine only removes files");
      }
      const [cwd = "", sessionId = "", ...names] = argumentsOf(command);
      const root = `${this.folder(cwd)}/.tmp/apex-hub/${sessionId}`;
      this.removals.push(root);
      if (this.exitCode !== null) {
        return { code: this.exitCode, signal: null, lost: false, stdout: "", stderr: "" };
      }
      const inside = [...this.files.keys()].filter((path) =>
        names.length === 0 ? path.startsWith(`${root}/`) : names.some((name) => path === `${root}/${name}`),
      );
      for (const path of inside) {
        this.files.delete(path);
      }
      const word = inside.length > 0 ? "removed" : "gone";
      return { code: 0, signal: null, lost: false, stdout: `/apex-files\0${word}\0/end\0`, stderr: "" };
    },
    stream: async (command, handlers) => {
      this.reach();
      const [cwd = "", sessionId = "", name = "", size = ""] = argumentsOf(command ?? "");
      const path = `${this.folder(cwd)}/.tmp/apex-hub/${sessionId}/${name}`;
      this.saves.push(path);
      if (this.delayMs > 0) {
        await Bun.sleep(this.delayMs);
      }
      const refusal = this.exitCode ?? this.exitCodeFor(name);
      const parts: Uint8Array[] = [];
      let finish: (exit: ProcessExit) => void = () => undefined;
      let open = true;
      const done = new Promise<ProcessExit>((resolve) => {
        finish = (exit) => {
          open = false;
          resolve(exit);
        };
      });
      const leave = (code: number): void => finish({ code, signal: null, lost: false });
      if (refusal !== null) {
        leave(refusal);
      }
      return {
        done,
        write: async (chunk) => {
          await this.gate;
          if (this.offline) {
            finish({ code: null, signal: null, lost: true });
          }
          if (!open) {
            throw new SshError("closed", "the remote process is gone");
          }
          parts.push(typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk));
          this.onChunk();
        },
        end: () => {
          if (!open) {
            return;
          }
          const whole = Buffer.concat(parts);
          if (whole.length !== Number(size)) {
            this.cut.push(path);
            leave(FILE_EXIT.cut);
            return;
          }
          this.files.set(path, whole);
          handlers.onStdout?.(Buffer.from(`/apex-files\0saved\0${path}\0/end\0`));
          leave(0);
        },
        signal: () => undefined,
        kill: async () => {
          finish({ code: null, signal: "KILL", lost: false });
          return done;
        },
        resize: () => undefined,
      };
    },
  });

  takes(command: string): boolean {
    return command.includes(shQuote(REMOVE_FILES_SCRIPT));
  }

  private reach(): void {
    if (this.offline) {
      throw new SshError("unreachable", "no route to host");
    }
  }

  private folder(cwd: string): string {
    return cwd === "~" || cwd.startsWith("~/") ? `${this.home}${cwd.slice(1)}` : cwd;
  }
}
