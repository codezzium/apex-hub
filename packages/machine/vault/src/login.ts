import { remoteCommand, SETUP_TOKEN_SCRIPT } from "@apex-hub/machine-scripts";
import type { RemoteProcess, Transport } from "@apex-hub/machine-ssh";

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const URL_CHARS = 2048;
const OSC8_URL = new RegExp(
  `${ESC}\\]8;[^;${BEL}${ESC}]*;(https://claude\\.(?:ai|com)/oauth/authorize[^${BEL}${ESC}]*)(?=[${BEL}${ESC}])`,
);
const PLAIN_URL = new RegExp(
  `https://claude\\.(?:ai|com)/oauth/authorize[^\\s${BEL}${ESC}]{0,${URL_CHARS}}(?=[\\s${BEL}${ESC}])`,
);
const TOKEN = new RegExp(`sk-ant-oat\\d{2}-[A-Za-z0-9_-]{20,400}(?=[\\s${BEL}${ESC}])`);
const OSC = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g");
const CURSOR_MOVE = new RegExp(`${ESC}\\[\\d*[CG]`, "g");
const CSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const SHORT_ESCAPE = new RegExp(`${ESC}[@-_]`, "g");
const OAUTH_ERROR = "OAuth error";
const NO_WAY_OUT =
  /ENOTFOUND|EAI_AGAIN|check your internet|ECONN[A-Z]+|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|getaddrinfo|socket hang up|time(?:d )?out|network|fetch failed|(?:unable|failed) to connect|could not connect/i;
export const looksOffline = (text: string): boolean => NO_WAY_OUT.test(text);
const HALF_CODE = /\b(?:full|whole|entire|complete)\s+code\b|\binvalid\s+code\b/i;
const ERROR_MS = 250;
const ANSWER_MS = 20_000;
const KEEP_CHARS = 32_768;
const LOOK_MS = 60;
const MOST_BYTES = 4 * 1024 * 1024;

export type LoginState = "starting" | "waiting_code" | "code_sent" | "done" | "failed" | "cancelled";

export type LoginFailure =
  | "no_token"
  | "no_claude"
  | "stopped"
  | "lost"
  | "code_refused"
  | "no_internet"
  | "no_answer"
  | "too_much";

export interface LoginEvents {
  readonly onUrl: (url: string) => void;
  readonly onToken: (token: string) => void;
  readonly onFail: (reason: string, failure: LoginFailure) => void;
  readonly onHalfCode?: () => void;
}

export function screenText(raw: string): string {
  return raw.replace(OSC, "").replace(CURSOR_MOVE, " ").replace(CSI, "").replace(SHORT_ESCAPE, "");
}

export function findUrl(raw: string): string | null {
  const linked = OSC8_URL.exec(raw)?.[1];
  if (linked !== undefined) {
    return linked;
  }
  return PLAIN_URL.exec(screenText(raw))?.[0] ?? null;
}

export function findToken(raw: string): string | null {
  return TOKEN.exec(raw)?.[0] ?? TOKEN.exec(screenText(raw))?.[0] ?? null;
}

export class LoginRelay {
  private buffer = "";
  private process: RemoteProcess | null = null;
  private url: string | null = null;
  private finished = false;
  private codeSent = false;
  private received = 0;
  private looking: ReturnType<typeof setTimeout> | null = null;
  private refusing: ReturnType<typeof setTimeout> | null = null;
  private answering: ReturnType<typeof setTimeout> | null = null;
  private readonly decoder = new TextDecoder();

  constructor(
    private readonly events: LoginEvents,
    private readonly answerMs = ANSWER_MS,
  ) {}

  async start(transport: Transport, command: readonly string[]): Promise<void> {
    this.process = await transport.stream(
      remoteCommand(SETUP_TOKEN_SCRIPT, [...command]),
      {
        onStdout: (chunk) => this.take(chunk),
        onStderr: (chunk) => this.take(chunk),
      },
      { pty: { cols: 500, rows: 50, term: "xterm-256color" } },
    );
    if (this.finished) {
      void this.process.kill().catch(() => undefined);
      return;
    }
    void this.process.done.then((exit) => {
      this.look();
      if (this.refusing !== null) {
        this.refuse();
      }
      if (exit.lost) {
        this.fail("the connection to the machine was lost during the sign-in", "lost");
      } else if (exit.code === 0) {
        this.fail("claude ended without a token", "no_token");
      } else if (exit.code === 127) {
        this.fail("Claude is not installed for this machine user", "no_claude");
      } else {
        this.fail("claude setup-token stopped", "stopped");
      }
    });
  }

  private take(chunk: Uint8Array): void {
    if (this.finished) {
      return;
    }
    this.received += chunk.byteLength;
    if (this.received > MOST_BYTES) {
      this.fail("claude setup-token printed too much", "too_much");
      return;
    }
    this.buffer = (this.buffer + this.decoder.decode(chunk, { stream: true })).slice(-KEEP_CHARS);
    this.looking ??= setTimeout(() => {
      this.looking = null;
      this.look();
    }, LOOK_MS);
  }

  private look(): void {
    if (this.finished) {
      return;
    }
    if (this.url === null) {
      const url = findUrl(this.buffer);
      if (url !== null) {
        this.url = url;
        this.events.onUrl(url);
      }
    }
    const token = findToken(this.buffer);
    if (token !== null) {
      this.finish();
      this.events.onToken(token);
      return;
    }
    if (!this.codeSent) {
      return;
    }
    const screen = screenText(this.buffer);
    const refusal = screen.lastIndexOf(OAUTH_ERROR);
    if (refusal !== -1 && /[\r\n]/.test(screen.slice(refusal))) {
      this.refuse();
    } else if (refusal !== -1) {
      this.refusing ??= setTimeout(() => this.refuse(), ERROR_MS);
    } else if (HALF_CODE.test(screen)) {
      this.codeSent = false;
      this.buffer = "";
      this.stopWaiting();
      this.events.onHalfCode?.();
    }
  }

  private refuse(): void {
    const screen = screenText(this.buffer);
    if (NO_WAY_OUT.test(screen.slice(screen.lastIndexOf(OAUTH_ERROR)))) {
      this.fail("claude could not reach claude.ai from this machine", "no_internet");
    } else {
      this.fail("claude did not accept the code", "code_refused");
    }
  }

  private stopWaiting(): void {
    for (const timer of [this.refusing, this.answering]) {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
    this.refusing = null;
    this.answering = null;
  }

  private finish(): void {
    this.finished = true;
    this.buffer = "";
    this.stopWaiting();
    void this.process?.kill().catch(() => undefined);
  }

  private fail(reason: string, failure: LoginFailure): void {
    if (!this.finished) {
      this.finish();
      this.events.onFail(reason, failure);
    }
  }

  async submitCode(code: string): Promise<void> {
    const clean = code.trim();
    if (
      this.process === null ||
      this.finished ||
      clean === "" ||
      [...clean].some((char) => char.charCodeAt(0) < 32)
    ) {
      throw new Error("no login is waiting for a code");
    }
    this.look();
    this.codeSent = true;
    this.buffer = "";
    this.stopWaiting();
    this.answering = setTimeout(
      () => this.fail("claude did not answer the code", "no_answer"),
      this.answerMs,
    );
    this.answering.unref?.();
    await this.process.write(clean);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await this.process.write("\r");
  }

  cancel(): void {
    if (!this.finished) {
      this.finish();
    }
  }
}
