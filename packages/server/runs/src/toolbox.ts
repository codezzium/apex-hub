import { type ClassifiedLine, HUB_SERVER } from "@apex-hub/core-transcript";

export interface ToolPlace {
  readonly sessionId: string;
  readonly grantId: string;
  readonly cwd: string;
}

export interface ToolAnswer {
  readonly text: string;
  readonly isError?: boolean;
}

export interface HubTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: object;
  call(place: ToolPlace, input: unknown): Promise<ToolAnswer>;
}

export interface Toolbox {
  readonly rules: readonly string[];
  readonly greeting: object;
  takes(line: ClassifiedLine): boolean;
  answer(line: ClassifiedLine): Promise<object | null>;
}

const PROTOCOL = "2025-11-25";
const CALL_MS = 5 * 60 * 1000;
const NO_METHOD = -32601;

const objectOf = (value: unknown): object | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;

const fieldOf = (value: unknown, name: string): unknown => {
  const object = objectOf(value);
  return object === null ? undefined : Reflect.get(object, name);
};

export function createToolbox(tools: readonly HubTool[], place: ToolPlace): Toolbox {
  const rules = tools.map(({ name }) => `mcp__${HUB_SERVER}__${name}`);
  const hello = (protocolVersion: string): object => ({
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: HUB_SERVER, version: "1" },
  });
  const list = {
    tools: tools.map(({ name, title, description, inputSchema }) => ({
      name,
      title,
      description,
      inputSchema,
      annotations: { title, readOnlyHint: true },
      _meta: { "anthropic/alwaysLoad": true },
    })),
  };

  const call = async (params: unknown): Promise<object> => {
    const tool = tools.find(({ name }) => name === fieldOf(params, "name"));
    const { text, isError = false } =
      tool === undefined
        ? { text: "The hub has no such tool.", isError: true }
        : await tool.call(place, fieldOf(params, "arguments"));
    return { content: [{ type: "text", text }], ...(isError ? { isError } : {}) };
  };

  const reply = async (message: unknown): Promise<object> => {
    const method = fieldOf(message, "method");
    const params = fieldOf(message, "params");
    if (method === "initialize") {
      const asked = fieldOf(params, "protocolVersion");
      return { result: hello(typeof asked === "string" ? asked : PROTOCOL) };
    }
    if (method === "tools/list") {
      return { result: list };
    }
    if (method === "tools/call") {
      return { result: await call(params) };
    }
    return method === "ping"
      ? { result: {} }
      : { error: { code: NO_METHOD, message: "the hub does not know this method" } };
  };

  return {
    rules,
    greeting: {
      sdkMcpServers: [HUB_SERVER],
      sdkMcpServerConfigs: { [HUB_SERVER]: { timeout: CALL_MS } },
      sdkMcpServerManifests: { [HUB_SERVER]: { initializeResult: hello(PROTOCOL), toolsListResult: list } },
    },
    takes({ controlRequest, json }) {
      return (
        (controlRequest?.subtype === "mcp_message" && fieldOf(json?.request, "server_name") === HUB_SERVER) ||
        (controlRequest?.subtype === "can_use_tool" && rules.includes(controlRequest.toolName ?? ""))
      );
    },
    async answer({ controlRequest, json }) {
      if (controlRequest?.subtype === "can_use_tool") {
        return { behavior: "allow", updatedInput: controlRequest.input };
      }
      const message = fieldOf(json?.request, "message");
      const id = fieldOf(message, "id");
      return {
        mcp_response: {
          jsonrpc: "2.0",
          ...(id === undefined ? { id: 0, result: {} } : { id, ...(await reply(message)) }),
        },
      };
    },
  };
}
