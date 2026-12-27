import type { ClaudeUpdateResult } from "@apex-hub/protocol";
import { type I18n, problemLine, problemText, reasonText, toast } from "@apex-hub/web-kit";
import type { RefObject } from "react";
import type { CommandsSource } from "./commands";

function updateMessage(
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

export function updateClaude(
  said: RefObject<I18n>,
  commands: CommandsSource,
  sessionId: string,
  machine: string,
): void {
  const toastId = toast.loading(said.current.t("app.update.running", { machine }));
  commands.updateClaude(sessionId).then(
    (result) => toast.update(toastId, updateMessage(said.current, result)),
    (error: unknown) =>
      toast.update(toastId, {
        type: "error",
        title: said.current.t("app.update.failed"),
        description: problemLine(problemText(said.current, error)),
      }),
  );
}
