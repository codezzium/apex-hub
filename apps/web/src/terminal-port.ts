import { TerminalClosedSchema, TerminalSchema, TerminalsSchema } from "@apex-hub/protocol/terminals";
import type { TerminalPort } from "@apex-hub/web-terminal";

export type AskTerminals = (op: string, args: object) => Promise<unknown>;

export function terminalPort(ask: AskTerminals): TerminalPort {
  return {
    open: async (id, beside, size) => TerminalSchema.parse(await ask("open", { id, beside, size })),
    list: async () => TerminalsSchema.parse(await ask("list", {})).items,
    close: async (id, sure) => TerminalClosedSchema.parse(await ask("close", { id, sure })),
  };
}
