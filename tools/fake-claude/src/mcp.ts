type Json = Readonly<Record<string, unknown>>;

type Status = "connected" | "failed" | "needs-auth" | "disabled";

interface FakeServer {
  readonly name: string;
  readonly source: string;
  readonly transport: "stdio" | "http";
  readonly config: Json;
  readonly tools: readonly string[];
}

export interface FakeMcpServer {
  readonly name: string;
  readonly status: Status;
  readonly source: string;
}

export type FakeMcpReply = { readonly body?: object } | { readonly error: string };

export const FAKE_MCP_SECRET = "fake-mcp-secret-value";
export const FAKE_MCP_CALLBACK = "http://localhost:41999/callback";

const BROKEN = "broken";
const TRACKER = "tracker";
const BROKEN_ERROR = 'Executable not found in $PATH: "no-such-command"';
const DONE: FakeMcpReply = {};

const SERVERS: readonly FakeServer[] = [
  {
    name: "docs",
    source: "project",
    transport: "stdio",
    config: { type: "stdio", command: "docs-server", args: ["--quiet"], env: { DOCS_KEY: FAKE_MCP_SECRET } },
    tools: ["search", "read_page", "list_pages", "recent_changes"],
  },
  {
    name: BROKEN,
    source: "project",
    transport: "stdio",
    config: { type: "stdio", command: "no-such-command", args: [], env: { SHOP_KEY: FAKE_MCP_SECRET } },
    tools: [],
  },
  {
    name: TRACKER,
    source: "user",
    transport: "http",
    config: {
      type: "http",
      url: `https://tracker.example.com/mcp?key=${FAKE_MCP_SECRET}`,
      headers: { Authorization: `Bearer ${FAKE_MCP_SECRET}` },
    },
    tools: ["find_issue", "add_comment"],
  },
];

function signInUrl(state: string): string {
  const url = new URL("https://auth.example.com/authorize");
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: "fake-client",
    code_challenge: "fake-challenge",
    code_challenge_method: "S256",
    redirect_uri: FAKE_MCP_CALLBACK,
    state,
  }).toString();
  return url.href;
}

export class FakeMcp {
  private readonly off = new Set<string>();
  private signIns = 0;
  private expected: string | null = null;
  private token = false;
  private trackerUp = false;

  servers(): FakeMcpServer[] {
    return SERVERS.map(({ name, source }) => ({ name, status: this.statusOf(name), source }));
  }

  control(request: Json): FakeMcpReply | null {
    if (request.subtype === "mcp_status") {
      return { body: { mcpServers: SERVERS.map((server) => this.described(server)) } };
    }
    const act = this.actionOf(request);
    if (act === null) {
      return null;
    }
    const server = SERVERS.find(({ name }) => name === request.serverName);
    return server === undefined ? { error: `Server not found: ${String(request.serverName)}` } : act(server);
  }

  private actionOf(request: Json): ((server: FakeServer) => FakeMcpReply) | null {
    switch (request.subtype) {
      case "mcp_reconnect":
        return ({ name }) => this.reconnect(name);
      case "mcp_toggle":
        return ({ name }) => this.toggle(name, request.enabled === true);
      case "mcp_authenticate":
        return (server) => this.authenticate(server);
      case "mcp_oauth_callback_url":
        return ({ name }) => this.takeCallback(name, String(request.callbackUrl));
      case "mcp_clear_auth":
        return ({ name }) => this.clearAuth(name);
      default:
        return null;
    }
  }

  private statusOf(name: string): Status {
    if (this.off.has(name)) {
      return "disabled";
    }
    if (name === BROKEN) {
      return "failed";
    }
    return name === TRACKER && !this.trackerUp ? "needs-auth" : "connected";
  }

  private described({ name, source, transport, config, tools }: FakeServer): object {
    const status = this.statusOf(name);
    return {
      name,
      status,
      ...(status === "failed" ? { error: BROKEN_ERROR } : {}),
      config,
      transport,
      scope: source,
      source,
      ...(status === "connected"
        ? {
            serverInfo: { name, version: "1.0.0" },
            tools: tools.map((tool) => ({ name: tool, description: `Does ${tool}`, annotations: {} })),
          }
        : {}),
    };
  }

  private reconnect(name: string): FakeMcpReply {
    if (this.off.has(name)) {
      return { error: `Server is disabled: ${name}` };
    }
    if (name === BROKEN) {
      return { error: BROKEN_ERROR };
    }
    if (name === TRACKER) {
      this.trackerUp = this.token;
      return this.token ? DONE : { error: "Server status: needs-auth" };
    }
    return DONE;
  }

  private toggle(name: string, enabled: boolean): FakeMcpReply {
    if (enabled) {
      this.off.delete(name);
    } else {
      this.off.add(name);
    }
    return DONE;
  }

  private authenticate({ name, transport }: FakeServer): FakeMcpReply {
    if (name !== TRACKER) {
      return { error: `Server type "${transport}" does not support OAuth authentication` };
    }
    this.signIns += 1;
    this.expected = `fake-state-${this.signIns}`;
    return {
      body: {
        authUrl: signInUrl(this.expected),
        requiresUserAction: true,
        callbackExpected: true,
        redirectScheme: "localhost",
        state: this.expected,
        callbackPort: Number(new URL(FAKE_MCP_CALLBACK).port),
      },
    };
  }

  private takeCallback(name: string, address: string): FakeMcpReply {
    if (name !== TRACKER || this.expected === null) {
      return { error: `No active OAuth flow for server: ${name}` };
    }
    const query = address.startsWith(`${FAKE_MCP_CALLBACK}?`) ? new URL(address).searchParams : null;
    const refusal = query?.get("error");
    if (query?.get("state") !== this.expected || (!query.has("code") && !refusal)) {
      return { error: "OAuth state mismatch" };
    }
    this.expected = null;
    if (refusal) {
      return { error: `OAuth error: ${refusal}` };
    }
    this.token = true;
    return DONE;
  }

  private clearAuth(name: string): FakeMcpReply {
    if (name === TRACKER) {
      this.token = false;
      this.trackerUp = false;
    }
    return { body: {} };
  }
}
