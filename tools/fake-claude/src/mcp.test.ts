import { describe, expect, test } from "bun:test";
import { FAKE_MCP_CALLBACK, FAKE_MCP_SECRET, FakeMcp, type FakeMcpReply } from "./mcp";

const BROKEN_ERROR = 'Executable not found in $PATH: "no-such-command"';

const statuses = (mcp: FakeMcp): string[] => mcp.servers().map(({ name, status }) => `${name} ${status}`);
const reading = (mcp: FakeMcp): string => JSON.stringify(mcp.control({ subtype: "mcp_status" }));
const on = (mcp: FakeMcp, subtype: string, serverName: string, more: object = {}): FakeMcpReply | null =>
  mcp.control({ subtype, serverName, ...more });

function openSignIn(mcp: FakeMcp): { readonly url: URL; readonly back: (query: object) => string } {
  const reply = on(mcp, "mcp_authenticate", "tracker");
  const body = reply !== null && "body" in reply ? (reply.body ?? {}) : {};
  const url = new URL(String(Reflect.get(body, "authUrl")));
  const state = url.searchParams.get("state") ?? "";
  expect(body).toEqual({
    authUrl: url.href,
    requiresUserAction: true,
    callbackExpected: true,
    redirectScheme: "localhost",
    state,
    callbackPort: 41999,
  });
  return {
    url,
    back: (query) =>
      `${url.searchParams.get("redirect_uri")}?${new URLSearchParams({ code: "c", state, ...query })}`,
  };
}

describe("the fake's MCP servers", () => {
  test("the start of a turn names three servers and nothing secret", () => {
    const servers = new FakeMcp().servers();
    expect(servers).toEqual([
      { name: "docs", status: "connected", source: "project" },
      { name: "broken", status: "failed", source: "project" },
      { name: "tracker", status: "needs-auth", source: "user" },
    ]);
    expect(JSON.stringify(servers)).not.toContain(FAKE_MCP_SECRET);
  });

  test("the status holds the tools, the error and a config with the secret in env, headers and url", () => {
    expect(new FakeMcp().control({ subtype: "mcp_status" })).toMatchObject({
      body: {
        mcpServers: [
          {
            name: "docs",
            status: "connected",
            scope: "project",
            config: { env: { DOCS_KEY: FAKE_MCP_SECRET } },
            tools: [
              { name: "search" },
              { name: "read_page" },
              { name: "list_pages" },
              { name: "recent_changes" },
            ],
          },
          { name: "broken", status: "failed", error: BROKEN_ERROR, config: { command: "no-such-command" } },
          {
            name: "tracker",
            status: "needs-auth",
            scope: "user",
            config: {
              url: `https://tracker.example.com/mcp?key=${FAKE_MCP_SECRET}`,
              headers: { Authorization: `Bearer ${FAKE_MCP_SECRET}` },
            },
          },
        ],
      },
    });
  });

  test("a server is switched off and on without a body in the answer", () => {
    const mcp = new FakeMcp();
    for (const name of ["docs", "broken", "tracker"]) {
      expect(on(mcp, "mcp_toggle", name, { enabled: false })).toEqual({});
    }
    expect(statuses(mcp)).toEqual(["docs disabled", "broken disabled", "tracker disabled"]);
    expect([reading(mcp).includes("recent_changes"), reading(mcp).includes("Executable")]).toEqual([
      false,
      false,
    ]);
    expect(on(mcp, "mcp_reconnect", "docs")).toEqual({ error: "Server is disabled: docs" });
    for (const name of ["docs", "broken", "tracker"]) {
      expect(on(mcp, "mcp_toggle", name, { enabled: true })).toEqual({});
    }
    expect(statuses(mcp)).toEqual(["docs connected", "broken failed", "tracker needs-auth"]);
  });

  test("connecting again works for the one that runs and gives the error of the one that does not", () => {
    const mcp = new FakeMcp();
    expect(on(mcp, "mcp_reconnect", "docs")).toEqual({});
    expect(on(mcp, "mcp_reconnect", "broken")).toEqual({ error: BROKEN_ERROR });
    expect(on(mcp, "mcp_reconnect", "tracker")).toEqual({ error: "Server status: needs-auth" });
    expect(statuses(mcp)).toEqual(["docs connected", "broken failed", "tracker needs-auth"]);
  });

  test("after the sign-in the tracker still asks for one until it connects again", () => {
    const mcp = new FakeMcp();
    const { url, back } = openSignIn(mcp);
    expect([url.protocol, url.host, url.searchParams.get("redirect_uri")]).toEqual([
      "https:",
      "auth.example.com",
      FAKE_MCP_CALLBACK,
    ]);
    expect(on(mcp, "mcp_oauth_callback_url", "tracker", { callbackUrl: back({}) })).toEqual({});
    expect(statuses(mcp)).toContain("tracker needs-auth");
    expect(on(mcp, "mcp_reconnect", "tracker")).toEqual({});
    expect(statuses(mcp)).toContain("tracker connected");
    expect(reading(mcp)).toContain("add_comment");
    expect(on(mcp, "mcp_clear_auth", "tracker")).toEqual({ body: {} });
    expect(statuses(mcp)).toContain("tracker needs-auth");
    expect(on(mcp, "mcp_reconnect", "tracker")).toEqual({ error: "Server status: needs-auth" });
  });

  test("only the address of the newest sign-in is taken, and only once", () => {
    const mcp = new FakeMcp();
    const send = (callbackUrl: string) => on(mcp, "mcp_oauth_callback_url", "tracker", { callbackUrl });
    const older = openSignIn(mcp);
    const { back } = openSignIn(mcp);
    const wrong = [
      older.back({}),
      back({ state: "other" }),
      back({}).replace("localhost", "example.com"),
      `${FAKE_MCP_CALLBACK}?state=fake-state-2`,
      "no address",
    ];
    expect(wrong.map(send)).toEqual(wrong.map(() => ({ error: "OAuth state mismatch" })));
    expect(send(back({}))).toEqual({});
    expect(send(back({}))).toEqual({ error: "No active OAuth flow for server: tracker" });
    const refused = openSignIn(mcp);
    expect(send(refused.back({ error: "access_denied" }))).toEqual({ error: "OAuth error: access_denied" });
    expect(send(refused.back({}))).toEqual({ error: "No active OAuth flow for server: tracker" });
  });

  test("a server without a sign-in, a server nobody knows and other requests are told apart", () => {
    const mcp = new FakeMcp();
    expect(on(mcp, "mcp_authenticate", "docs")).toEqual({
      error: 'Server type "stdio" does not support OAuth authentication',
    });
    for (const subtype of [
      "mcp_reconnect",
      "mcp_toggle",
      "mcp_authenticate",
      "mcp_oauth_callback_url",
      "mcp_clear_auth",
    ]) {
      expect(on(mcp, subtype, "nope")).toEqual({ error: "Server not found: nope" });
    }
    expect([
      mcp.control({ subtype: "initialize" }),
      on(mcp, "mcp_set_servers", "docs"),
      mcp.control({}),
    ]).toEqual([null, null, null]);
    expect(statuses(mcp)).toEqual(["docs connected", "broken failed", "tracker needs-auth"]);
  });
});
