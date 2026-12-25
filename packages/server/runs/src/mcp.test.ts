import { describe, expect, test } from "bun:test";
import { McpListSchema, type McpServer, McpSignInSchema, type McpState } from "@apex-hub/protocol";
import { callbackAddress, mcpErrorOf, mcpServersOf, signInUrlOf } from "./mcp";

const SECRET = "Planted-Secret-4711";
const TOKEN = `sk-ant-oat01-${"Planted_".repeat(8)}`;

const config = {
  type: "http",
  command: `/opt/${SECRET}/run`,
  args: ["--key", SECRET],
  env: { DOCS_KEY: SECRET, DEBUG: "1" },
  headers: { Authorization: `Bearer ${SECRET}` },
  url: `https://dev:${SECRET}@mcp.example.com/planted-path/mcp?key=${SECRET}`,
};

const server = (name: string, status: string, more: object = {}) => ({
  name,
  status,
  config,
  transport: "http",
  scope: "project",
  source: "project",
  ...more,
});

const shown = (value: unknown): string => JSON.stringify(value).toLowerCase();

describe("the servers in claude's answer", () => {
  test("only the named fields come out, trouble first and then by name", () => {
    const servers = mcpServersOf({
      mcpServers: [
        server("wiki 10", "connected", {
          tools: [{ name: "search", description: SECRET }, { name: "read" }],
          serverInfo: { name: SECRET, version: "1" },
        }),
        server("Wiki 9", "disabled"),
        server("tracker", "needs-auth", { scope: "user" }),
        server("alpha", "pending", { tools: [] }),
        server("zeta", "failed", { error: "Connection closed" }),
        server("broken", "failed", { error: 'Executable not found in $PATH: "no-such-command"' }),
      ],
    });
    const row = (name: string, state: McpState, more: Partial<McpServer> = {}): McpServer => ({
      name,
      state,
      scope: "project",
      tools: null,
      error: null,
      ...more,
    });
    expect(servers).toEqual([
      row("broken", "failed", { error: 'Executable not found in $PATH: "no-such-command"' }),
      row("zeta", "failed", { error: "Connection closed" }),
      row("tracker", "needs-auth", { scope: "user" }),
      row("alpha", "pending", { tools: 0 }),
      row("Wiki 9", "disabled"),
      row("wiki 10", "connected", { tools: 2 }),
    ]);
    expect(shown(servers)).not.toContain("planted");
    expect(McpListSchema.parse({ servers })).toEqual({ servers });
  });

  test("a state nobody knows is a failure only when there is an error with it", () => {
    const states = mcpServersOf({
      mcpServers: [
        server("a", "blocked", { error: "Not allowed here" }),
        server("b", "blocked"),
        server("c", "blocked", { error: "\u001b[0m \n" }),
        { name: "d" },
      ],
    }).map(({ name, state, error }) => [name, state, error]);
    expect(states).toEqual([
      ["a", "failed", "Not allowed here"],
      ["b", "pending", null],
      ["c", "pending", null],
      ["d", "pending", null],
    ]);
  });

  test("what is not a list of servers gives none, and odd parts are left out", () => {
    for (const body of [{}, { mcpServers: null }, { mcpServers: "docs" }, { mcpServers: { a: 1 } }]) {
      expect(mcpServersOf(body)).toEqual([]);
    }
    expect(
      mcpServersOf({
        mcpServers: [
          null,
          "docs",
          [],
          { status: "failed" },
          { name: "", status: "failed" },
          { name: 7, status: "failed" },
          { name: "odd", status: 1, scope: "planted scope", tools: "4", error: { text: "x" }, config: [1] },
          server("strange", "failed", { error: "no", config: { env: { a: { toString: 1 } }, url: 5 } }),
        ],
      }),
    ).toEqual([
      { name: "strange", state: "failed", scope: "project", tools: null, error: "no" },
      { name: "odd", state: "pending", scope: null, tools: null, error: null },
    ]);
  });

  test("names, texts and the list have a limit, and a cut never drops a server in trouble", () => {
    const servers = mcpServersOf({
      mcpServers: [
        ...Array.from({ length: 150 }, (_, index) => server(`s${index}`, "connected")),
        server("n".repeat(500), "failed", { error: "😀".repeat(400) }),
      ],
    });
    const [first] = servers;
    expect([servers.length, first?.name.length, first?.state]).toEqual([100, 200, "failed"]);
    expect(first?.error?.length).toBeLessThanOrEqual(300);
    expect(first?.error).toEndWith("…");
    expect(first?.error?.isWellFormed()).toBe(true);
    expect(McpListSchema.safeParse({ servers }).success).toBe(true);
  });

  test("a name with hidden signs shows them, so it cannot pass for another server", () => {
    const names = mcpServersOf({
      mcpServers: [
        server("docs", "connected"),
        server("do\u0007cs", "connected"),
        server("docs\u202e", "connected"),
      ],
    }).map(({ name }) => name);
    expect(names.toSorted()).toEqual(["docs", "docs\ufffd", "do\ufffdcs"].toSorted());
  });
});

describe("the error text of a server", () => {
  test("no key in it comes out, in whatever way it was written", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["Connection closed", "Connection closed"],
      ["HTTP:404 from the server", "HTTP:404 from the server"],
      ["\u001b[31mHTTP 401\u001b[0m\r\n\tat line 2\u0000", "HTTP 401 at line 2"],
      [`fetch failed: https://mcp.example.com:8443/${SECRET}`, "fetch failed: https://mcp.example.com:8443"],
      [`fetch failed: http://dev:${SECRET}@10.0.0.5/`, "fetch failed: http://10.0.0.5"],
      [
        `POST "HTTPS://mcp.example.com/x?key=${SECRET}#${SECRET}": 404`,
        'POST "https://mcp.example.com": 404',
      ],
      [`(see https://[::1]:80/${SECRET}).`, "(see https://[::1]:80)."],
      [`no answer from https://my_host?${SECRET}`, "no answer from https://my_host"],
      [`url=https://example.com&key=${SECRET} refused`, "url=https://… refused"],
      [`{"url":"https://example.com","token","${SECRET}"} refused`, '{"url":"https://…"} refused'],
      ["https://dev:pla/nted@example.com/ refused", "https://… refused"],
      [`https:\\/\\/mcp.example.com\\/${SECRET} refused`, "https://mcp.example.com refused"],
      [`https%3A%2F%2Fexample.com%2F${SECRET} refused`, "https://… refused"],
      [`refused ${TOKEN}`, "refused sk-ant-***"],
      [`refused sk-ant-\u001b[1moat01-${"Planted\u200b_".repeat(8)}`, "refused sk-ant-***"],
      [`https://${TOKEN.slice(0, 60)}.example.com/ refused`, "https://… refused"],
      [`x${" https://example.com/".padEnd(3990, "x")} ${TOKEN}`, "x https://example.com…"],
      [`x${TOKEN.repeat(80)}`, "…"],
    ];
    for (const [raw, text] of cases) {
      expect(mcpErrorOf(raw)).toBe(text);
      expect([shown(mcpErrorOf(raw)).includes("planted"), shown(mcpErrorOf(raw)).includes("nted")]).toEqual([
        false,
        false,
      ]);
    }
    expect([mcpErrorOf(null), mcpErrorOf(7), mcpErrorOf(" \n ")]).toEqual([null, null, null]);
  });

  test("a secret handed over as an argument is masked, the rest of the command stays readable", () => {
    const args = [
      "-y",
      "mcp-remote-example",
      "https://mcp.example.com/sse",
      "--header",
      "Authorization: Bearer abcdefgh12345678",
      "--api-key=another-secret-1",
      "--verbose",
    ];
    const error = `spawn npx ${args.join(" ")} ENOENT`;
    expect(mcpErrorOf(error, { command: "npx", args })).toBe(
      "spawn npx -y mcp-remote-example https://mcp.example.com --header *** Bearer *** --api-key=*** --verbose ENOENT",
    );
  });

  test("a value of the config that the error repeats is masked", () => {
    const cases: readonly (readonly [string, string])[] = [
      [`{"error":"the key ${SECRET} is not known"}`, '{"error":"the key *** is not known"}'],
      ["Cannot POST /planted-path/mcp", "Cannot POST /***/mcp"],
      [`dev:${SECRET} may not`, "dev:*** may not"],
      ["Bearer is missing, DEBUG is 1", "Bearer is missing, DEBUG is 1"],
    ];
    for (const [error, text] of cases) {
      const [read] = mcpServersOf({ mcpServers: [server("docs", "failed", { error })] });
      expect(read?.error).toBe(text);
    }
    const nested = { env: { A: "planted-one", B: "planted-one-two" } };
    expect(mcpErrorOf("planted-one-two planted-one", nested)).toBe("*** ***");
  });
});

describe("the address a person opens to sign in", () => {
  test("it is an http address without a user in it", () => {
    const url =
      "https://auth.example.com/authorize?client_id=lab&redirect_uri=http%3A%2F%2Flocalhost%3A41999%2Fcallback";
    expect(signInUrlOf({ authUrl: url, state: "s", callbackPort: 41999 })).toBe(url);
    expect(McpSignInSchema.parse({ url: signInUrlOf({ authUrl: url }) })).toEqual({ url, paste: true });
    expect(signInUrlOf({ authUrl: "http://127.0.0.1:4100/authorize" })).toBe(
      "http://127.0.0.1:4100/authorize",
    );
    expect(signInUrlOf({ authUrl: "https:auth.example.com/a\tb\u202e" })).toBe(
      "https://auth.example.com/ab%E2%80%AE",
    );
    const long = "https://auth.example.com/authorize?state=";
    expect(signInUrlOf({ authUrl: long.padEnd(4000, "x") })).toHaveLength(4000);
    const refused: readonly unknown[] = [
      undefined,
      null,
      7,
      "",
      "auth.example.com/authorize",
      "javascript:alert(1)//https://auth.example.com",
      "data:text/html,hello",
      "file:///etc/passwd",
      `https://dev:${SECRET}@auth.example.com/authorize`,
      "https://dev@auth.example.com/authorize",
      `https://:${SECRET}@auth.example.com/authorize`,
      long.padEnd(4001, "x"),
      long.padEnd(4001, " "),
      `${long}${"ş".repeat(1500)}`,
    ];
    expect(refused.map((authUrl) => signInUrlOf({ authUrl }))).toEqual(refused.map(() => null));
  });
});

describe("the address a person pastes after the sign-in", () => {
  const address = "http://localhost:41999/callback?code=a%2Bb+c&state=S~1";

  test("it comes back as it was written, without the spaces and quotes around it", () => {
    const written = [
      address,
      "http://127.0.0.1:41999/callback?state=s&code=c&iss=https%3A%2F%2Fauth.example.com",
      "http://[::1]:41999/?code=c&state=s",
      "HTTP://LocalHost:8080?code=c&state=s#_=_",
      "http://localhost:41999/callback?error=access_denied&error_description=no",
    ];
    expect(written.map(callbackAddress)).toEqual(written);
    for (const around of [
      `  ${address}\n`,
      `"${address}"`,
      ` '${address}' `,
      `“${address}”`,
      `<${address}>`,
    ]) {
      expect(callbackAddress(around)).toBe(address);
    }
    expect(callbackAddress(` "${address.padEnd(8000, "x")}" `)).toHaveLength(8000);
  });

  test("anything else is refused", () => {
    const refused = [
      "",
      "   ",
      "c",
      "localhost:41999/callback?code=c&state=s",
      "https://localhost:41999/callback?code=c&state=s",
      "http://localhost/callback?code=c&state=s",
      "http://localhost:/callback?code=c&state=s",
      "http://localhost:99999/callback?code=c&state=s",
      "http://example.com:41999/callback?code=c&state=s",
      "http://localhost.example.com:41999/callback?code=c&state=s",
      "http://localhost:41999@example.com/callback?code=c&state=s",
      "http://dev:x@localhost:41999/callback?code=c&state=s",
      "http://127.1:41999/callback?code=c&state=s",
      "http://0x7f000001:41999/callback?code=c&state=s",
      "http://localhost:41999\\@example.com/?code=c&state=s",
      "http://localhost:41999/callback",
      "http://localhost:41999/callback?code=c",
      "http://localhost:41999/callback?state=s",
      "http://localhost:41999/callback?code=&state=s",
      "http://localhost:41999/callback?error=",
      "http://localhost:41999/callback#code=c&state=s",
      "http://localhost:41999/callback?code=c &state=s",
      "http://localhost:41999/callback?code=c\n&state=s",
      "http://localhost:41999/callback?code=c\u200b&state=s",
      `see ${address}`,
      `${address} ${address}`,
      address.padEnd(8001, "x"),
    ];
    expect(refused.map((text) => [text.slice(0, 80), callbackAddress(text)])).toEqual(
      refused.map((text) => [text.slice(0, 80), null]),
    );
  });
});
