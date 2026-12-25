import { describe, expect, test } from "bun:test";
import type { ProcessExit, RemoteProcess, StreamHandlers } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { findToken, findUrl, LoginRelay, screenText } from "./login";

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const URL = "https://claude.ai/oauth/authorize?code=true&client_id=x&state=y";
const TOKEN = `sk-ant-oat01-${"Ab9_-".repeat(10)}`;

function fakeTransport() {
  let handlers: StreamHandlers = {};
  let finish: (exit: ProcessExit) => void = () => undefined;
  const written: string[] = [];
  const commands: string[] = [];
  let killed = false;
  const transport = stubTransport({
    stream: async (command: string | null, next: StreamHandlers, options?: { pty?: unknown }) => {
      commands.push(`${command} pty=${options?.pty !== undefined}`);
      handlers = next;
      const process: RemoteProcess = {
        done: new Promise<ProcessExit>((resolve) => {
          finish = resolve;
        }),
        write: async (data) => {
          written.push(String(data));
        },
        end: () => undefined,
        signal: () => undefined,
        kill: async () => {
          killed = true;
          return { code: null, signal: "KILL", lost: false };
        },
        resize: () => undefined,
      };
      return process;
    },
  });
  return {
    transport,
    written,
    commands,
    killed: () => killed,
    say: (text: string) => handlers.onStdout?.(new TextEncoder().encode(text)),
    exit: (code: number) => finish({ code, signal: null, lost: false }),
    lose: () => finish({ code: null, signal: null, lost: true }),
  };
}

describe("setup-token relay", () => {
  test("a screen full of half links is read at once", () => {
    const started = performance.now();
    for (let at = 0; at < 20; at++) {
      expect(findUrl("https://claude.ai/oauth/authorize".repeat(1000))).toBeNull();
    }
    expect(performance.now() - started).toBeLessThan(500);
    expect(findUrl(`${URL}${"&x=1".repeat(200)} `)).toBe(`${URL}${"&x=1".repeat(200)}`);
  });

  test("finds the link in OSC 8 and plain text, and the token only with an end", () => {
    expect(findUrl(`x ${ESC}]8;;${URL}${BEL}label${ESC}]8;;${BEL}`)).toBe(URL);
    expect(findUrl(`see${ESC}[1C${URL} now`)).toBe(URL);
    expect(findUrl("nothing here")).toBeNull();
    for (const half of [`${ESC}]8;;${URL.slice(0, 50)}`, `see ${URL.slice(0, 50)}`]) {
      expect(findUrl(half)).toBeNull();
    }
    expect(findUrl(`${ESC}]8;;${URL}${ESC}\\label`)).toBe(URL);
    expect(findUrl(`see ${URL}${BEL}`)).toBe(URL);
    expect(findUrl(`see ${URL}\r\n`)).toBe(URL);
    expect(findUrl(`${ESC}]8;;https://example.com/phish${BEL}Docs${ESC}]8;;${BEL}`)).toBeNull();
    expect(findUrl(`${ESC}]8;;https://example.com/a${BEL}x${ESC}]8;;${BEL} ${ESC}]8;;${URL}${BEL}y`)).toBe(
      URL,
    );
    expect(findToken(`${ESC}[1m${TOKEN}${ESC}[0m`)).toBe(TOKEN);
    expect(findToken(TOKEN.slice(0, 40))).toBeNull();
    expect(screenText(`${ESC}[31mOAuth error${ESC}[0m`)).toBe("OAuth error");
  });

  test("relays the link, sends the code with a separate enter, and hands over the token once", async () => {
    const fake = fakeTransport();
    const seen: string[] = [];
    const relay = new LoginRelay({
      onUrl: (url) => seen.push(`url ${url}`),
      onToken: (token) => seen.push(`token ${token === TOKEN}`),
      onFail: (reason) => seen.push(`fail ${reason}`),
    });
    await relay.start(fake.transport, ["claude"]);
    expect(fake.commands[0]).toContain("setup-token");
    expect(fake.commands[0]).toEndWith("'claude' pty=true");
    fake.say(
      `Welcome (an OAuth error means a wrong code)\r\n${ESC}]8;;${URL}${BEL}${URL}${ESC}]8;;${BEL}\r\nPaste code here > `,
    );
    await relay.submitCode("  abc#def  ");
    expect(fake.written).toEqual(["abc#def", "\r"]);
    fake.say("\r\nVerifying\r\n");
    fake.say(`\r\n${ESC}[1m${TOKEN}`);
    fake.say(`${ESC}[0m\r\n`);
    fake.say(`${TOKEN} again\r\n`);
    fake.exit(0);
    await Bun.sleep(1);
    expect(seen).toEqual([`url ${URL}`, "token true"]);
    expect(fake.killed()).toBe(true);
    await expect(relay.submitCode("x")).rejects.toThrow();
  });

  test("a refused code or an early exit fails the login", async () => {
    const refused = fakeTransport();
    const failures: string[] = [];
    const relay = new LoginRelay({
      onUrl: () => undefined,
      onToken: () => failures.push("token"),
      onFail: (reason) => failures.push(reason),
    });
    await relay.start(refused.transport, ["claude"]);
    refused.say(`OAuth error before any code\r\n`);
    await relay.submitCode("bad");
    refused.say(`${ESC}[31mOAuth error: Invalid code${ESC}[0m\r\n`);
    await Bun.sleep(100);
    expect(failures).toEqual(["claude did not accept the code"]);
    await expect(relay.submitCode("bad\nrm -rf ~")).rejects.toThrow();

    const early = fakeTransport();
    const ended: string[] = [];
    const second = new LoginRelay({
      onUrl: () => undefined,
      onToken: () => undefined,
      onFail: (reason) => ended.push(reason),
    });
    await second.start(early.transport, ["claude"]);
    early.exit(1);
    await Bun.sleep(1);
    expect(ended).toEqual(["claude setup-token stopped"]);

    const missing = fakeTransport();
    const third = new LoginRelay({
      onUrl: () => undefined,
      onToken: () => undefined,
      onFail: (reason) => ended.push(reason),
    });
    await third.start(missing.transport, ["claude"]);
    missing.exit(127);
    await Bun.sleep(1);
    expect(ended.at(-1)).toBe("Claude is not installed for this machine user");
  });

  test("tiny packets are looked at together, endless output ends the sign-in, and a cancelled start is stopped", async () => {
    const found: string[] = [];
    const listen = () =>
      new LoginRelay({
        onUrl: (url) => found.push(url),
        onToken: () => found.push("token"),
        onFail: (reason) => found.push(reason),
      });
    const slow = fakeTransport();
    await listen().start(slow.transport, ["claude"]);
    const url = "https://claude.ai/oauth/authorize?code=true&state=s";
    for (const char of `${"x".repeat(40_000)}\r\n${url}\r\n`) {
      slow.say(char);
    }
    expect(found).toEqual([]);
    await Bun.sleep(100);
    expect(found).toEqual([url]);

    const loud = fakeTransport();
    await listen().start(loud.transport, ["claude"]);
    for (let index = 0; index < 5; index++) {
      loud.say("y".repeat(1024 * 1024));
    }
    expect(found.at(-1)).toBe("claude setup-token printed too much");

    const late = fakeTransport();
    const relay = listen();
    const starting = relay.start(late.transport, ["claude"]);
    relay.cancel();
    await starting;
    expect(late.killed()).toBe(true);
  });

  test("half a code leaves the sign-in open, and the whole one goes on", async () => {
    const fake = fakeTransport();
    const seen: string[] = [];
    const relay = new LoginRelay({
      onUrl: () => undefined,
      onToken: () => seen.push("token"),
      onFail: (_reason, failure) => seen.push(failure),
      onHalfCode: () => seen.push("half"),
    });
    await relay.start(fake.transport, ["claude"]);
    await relay.submitCode("only-half");
    fake.say(
      `\r ✘ That doesn't${ESC}[1Clook${ESC}[1Clike${ESC}[1Cthe${ESC}[1Cfull${ESC}[1Ccode.\r   Copy all of it, including the # in the middle.\r\n`,
    );
    await Bun.sleep(100);
    expect(seen).toEqual(["half"]);
    await relay.submitCode("whole#code");
    fake.say(`${TOKEN}\r\n`);
    await Bun.sleep(100);
    expect(seen).toEqual(["half", "token"]);
  });

  test("silence after the code, a lost machine and a machine without internet end it with their own reason", async () => {
    const ending = async (
      act: (fake: ReturnType<typeof fakeTransport>) => void,
      waitMs = 5000,
    ): Promise<string[]> => {
      const fake = fakeTransport();
      const seen: string[] = [];
      const relay = new LoginRelay(
        {
          onUrl: () => undefined,
          onToken: () => seen.push("token"),
          onFail: (_reason, failure) => seen.push(failure),
        },
        waitMs,
      );
      await relay.start(fake.transport, ["claude"]);
      await relay.submitCode("whole#code");
      act(fake);
      await Bun.sleep(350);
      return seen;
    };
    expect(await ending(() => undefined, 400)).toEqual(["no_answer"]);
    expect(await ending((fake) => fake.lose())).toEqual(["lost"]);
    expect(
      await ending((fake) =>
        fake.say(
          "\r ✘ OAuth error: Couldn't get an answer from the sign-in service (EAI_AGAIN). Check your internet connection, then try again.\r\n",
        ),
      ),
    ).toEqual(["no_internet"]);
    expect(await ending((fake) => fake.say("OAuth error: Request failed with status code 400"))).toEqual([
      "code_refused",
    ]);
  });
});
