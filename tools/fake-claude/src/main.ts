import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { FAKE_DEFAULT_MODEL, FakeClaude, fakeUsageInfo } from "./fake";

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function printRateInfo(): object {
  const raw = process.env.FAKE_CLAUDE_RATE_INFO ?? "";
  if (raw === "") {
    return fakeUsageInfo(Date.now());
  }
  let value: unknown = null;
  try {
    value = JSON.parse(raw);
  } catch {}
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    process.stderr.write("FAKE_CLAUDE_RATE_INFO must hold a JSON object\n");
    process.exit(2);
  }
  return value;
}

function printRefusal(): string | undefined {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN ?? "";
  if (!/^sk-ant-oat\d{2}-/.test(token)) {
    return "Invalid API key · Please run /login";
  }
  return token.endsWith("DEAD") ? "OAuth token has been revoked · Please run /login" : undefined;
}

async function print(prompt: string): Promise<never> {
  const json = flag("--output-format") === "stream-json";
  if (json && !process.argv.includes("--verbose")) {
    process.stderr.write("Error: When using --print, --output-format=stream-json requires --verbose\n");
    process.exit(1);
  }
  const refusal = printRefusal();
  const result = await new Promise<{ readonly text: string; readonly failed: boolean }>((resolve) => {
    const fake = new FakeClaude(
      {
        sessionId: crypto.randomUUID(),
        model: flag("--model") ?? FAKE_DEFAULT_MODEL,
        permissionMode: "default",
        history: [],
        now: () => Date.now(),
        newId: () => crypto.randomUUID(),
        tickMs: 0,
        rateInfo: printRateInfo(),
        ...(refusal === undefined ? {} : { refusal }),
      },
      {
        emit: (line) => {
          if (json) {
            process.stdout.write(`${JSON.stringify(line)}\n`);
          }
          if (Reflect.get(line, "type") === "result") {
            const text = Reflect.get(line, "result");
            resolve({
              text: typeof text === "string" ? text : "",
              failed: Reflect.get(line, "is_error") === true,
            });
          }
        },
        remember: () => undefined,
        fail: (message) => {
          process.stderr.write(`${message}\n`);
          process.exit(1);
        },
      },
    );
    fake.input(JSON.stringify({ type: "user", message: { role: "user", content: prompt } }));
  });
  if (!json) {
    process.stdout.write(`${result.text}\n`);
  }
  process.exit(result.failed ? 1 : 0);
}

function authStatus(): never {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN ?? "";
  const loggedIn = /^sk-ant-oat\d{2}-/.test(token);
  process.stdout.write(
    `${JSON.stringify(
      loggedIn
        ? {
            loggedIn,
            authMethod: "oauth_token",
            email: `fake-${token.slice(-4).toLowerCase()}@example.test`,
            subscriptionType: "max",
          }
        : { loggedIn },
    )}\n`,
  );
  process.exit(loggedIn ? 0 : 1);
}

async function setupToken(): Promise<never> {
  const esc = String.fromCharCode(27);
  const bel = String.fromCharCode(7);
  const url = "https://claude.ai/oauth/authorize?code=true&client_id=fake-client&state=fake";
  process.stdout.write(`${esc}[2J${esc}[HWelcome to Claude Code\r\n\r\n`);
  process.stdout.write(`Browser didn't open? Use the url below to sign in:\r\n\r\n`);
  process.stdout.write(`${esc}]8;;${url}${bel}${url}${esc}]8;;${bel}\r\n\r\n`);
  process.stdout.write("Paste code here if prompted > ");
  const reader = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  let code = await new Promise<string>((resolve) => reader.once("line", resolve));
  while (code.trim().startsWith("half")) {
    process.stdout.write(
      "\r ✘ That doesn't look like the full code.\r   Copy all of it, including the # in the middle.\r\n",
    );
    process.stdout.write("Paste code here if prompted > ");
    code = await new Promise<string>((resolve) => reader.once("line", resolve));
  }
  reader.close();
  if (code.trim().startsWith("silent")) {
    await Bun.sleep(600_000);
  }
  if (code.trim() !== "fake-code") {
    const why = code.trim().startsWith("offline")
      ? "Couldn't get an answer from the sign-in service (EAI_AGAIN)."
      : "Invalid code";
    process.stdout.write(`\r\n${esc}[31mOAuth error: ${why}${esc}[0m\r\n`);
    await Bun.sleep(200);
    process.exit(1);
  }
  const token = `sk-ant-oat01-${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  process.stdout.write(
    `\r\n${esc}[32m✓ Long-lived authentication token created successfully!${esc}[0m\r\n\r\n`,
  );
  process.stdout.write(`Your OAuth token (valid for 1 year):\r\n\r\n${esc}[1m${token}${esc}[0m\r\n\r\n`);
  await Bun.sleep(30_000);
  process.exit(0);
}

if (process.argv[2] === "--version") {
  process.stdout.write(`${process.env.FAKE_CLAUDE_VERSION ?? "2.1.346"} (Claude Code)\n`);
  process.exit(0);
}
if (process.argv[2] === "auth" && process.argv[3] === "status") {
  authStatus();
}
if (process.argv[2] === "setup-token") {
  await setupToken();
}
const printPrompt = process.argv.includes("--input-format") ? undefined : flag("-p");
if (printPrompt !== undefined) {
  await print(printPrompt);
}

const resumed = flag("--resume");
const sessionId = resumed ?? flag("--session-id") ?? crypto.randomUUID();
const dir = join(homedir(), ".fake-claude");
mkdirSync(dir, { recursive: true });
const historyFile = join(dir, `${sessionId}.txt`);
const history =
  resumed !== undefined && existsSync(historyFile)
    ? readFileSync(historyFile, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
    : [];

const fake = new FakeClaude(
  {
    sessionId,
    model: flag("--model") ?? FAKE_DEFAULT_MODEL,
    permissionMode: flag("--permission-mode") ?? "default",
    history,
    now: () => Date.now(),
    newId: () => crypto.randomUUID(),
    tickMs: Number(process.env.FAKE_CLAUDE_TICK_MS ?? "100"),
    partial: process.argv.includes("--include-partial-messages"),
    replay: process.argv.includes("--replay-user-messages"),
  },
  {
    emit: (line) => {
      process.stdout.write(`${JSON.stringify(line)}\n`);
    },
    remember: (text) => appendFileSync(historyFile, `${text.replaceAll("\n", " ")}\n`),
    fail: (message) => {
      process.stderr.write(`${message}\n`);
      process.exit(1);
    },
  },
);

const lines = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
lines.on("line", (line) => fake.input(line));
process.on("SIGTERM", () => process.exit(143));
