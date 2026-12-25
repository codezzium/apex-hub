import { ClaudeCommandsSchema, type ClaudeUpdateResult, ClaudeUpdateResultSchema } from "@apex-hub/protocol";
import type { SlashCommandInfo } from "@apex-hub/web-chat";
import { type I18n, problemLine, reasonText } from "@apex-hub/web-kit";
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

export function updateMessage(
  i18n: I18n,
  result: ClaudeUpdateResult,
): {
  readonly type: "success" | "info" | "warning" | "error";
  readonly title: string;
  readonly description?: string;
} {
  switch (result.state) {
    case "updated":
      return {
        type: "success",
        title: i18n.t("app.update.updated", { from: result.from ?? "?", to: result.to ?? "?" }),
      };
    case "current":
      return {
        type: "info",
        title: i18n.t("app.update.current", { version: result.from ?? result.to ?? "?" }),
      };
    case "behind":
      return { type: "warning", title: i18n.t("app.update.behind", { version: result.from ?? "?" }) };
    default:
      return {
        type: result.state === "missing" ? "warning" : "error",
        title: i18n.t("app.update.failed"),
        ...(result.reason === undefined
          ? {}
          : { description: problemLine(reasonText(i18n, result.reason, "machine_offline")) }),
      };
  }
}
