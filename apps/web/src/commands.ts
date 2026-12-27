import { ClaudeCommandsSchema, type ClaudeUpdateResult, ClaudeUpdateResultSchema } from "@apex-hub/protocol";
import type { SlashCommandInfo } from "@apex-hub/web-chat";
import type { SyncClient } from "@apex-hub/web-sync";

export interface CommandsSource {
  list(
    sessionId: string,
    options?: { readonly probe?: boolean },
  ): Promise<readonly SlashCommandInfo[] | null>;
  updateClaude(sessionId: string): Promise<ClaudeUpdateResult>;
}

export function commandsSource(sync: Pick<SyncClient, "request">, newId: () => string): CommandsSource {
  return {
    async list(sessionId, options = {}) {
      return ClaudeCommandsSchema.parse(
        await sync.request("commands.list", { sessionId, probe: options.probe !== false }),
      ).commands;
    },
    async updateClaude(sessionId) {
      return ClaudeUpdateResultSchema.parse(
        await sync.request("commands.updateClaude", { sessionId }, { opId: newId() }),
      );
    },
  };
}
