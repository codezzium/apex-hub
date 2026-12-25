import { HubError } from "@apex-hub/protocol";
import { type DraftPort, type FilePort, restoreDraft } from "@apex-hub/web-chat";
import { type I18n, problemText, type ToastAction, toast } from "@apex-hub/web-kit";
import type { StoreOptions } from "@apex-hub/web-store";

const NO_WAY_IN: ReadonlySet<string | undefined> = new Set(["session_read_only", "machine_access_removed"]);

function open({ t }: I18n, sessionId: string): ToastAction {
  return {
    label: t("app.expired.open"),
    onClick: () => {
      location.hash = `#/s/${sessionId}`;
    },
  };
}

export function tellReturned(words: I18n, sessionId: string, refusal: unknown, readOnly = false): void {
  const closed = readOnly || (refusal instanceof HubError && NO_WAY_IN.has(refusal.detail?.problem));
  const why = refusal === undefined ? words.t("app.returned.old") : problemText(words, refusal).why;
  toast.error(words.t("app.returned"), {
    id: `returned:${sessionId}`,
    description: `${why} ${words.t(closed ? "app.returned.below" : "app.returned.kept")}`,
    timeout: 0,
    ...(location.hash === `#/s/${sessionId}` ? {} : { action: open(words, sessionId) }),
  });
}

export function comeBack(
  drafts: DraftPort,
  files: FilePort,
  i18n: () => I18n,
  isReadOnly: (sessionId: string) => boolean = () => false,
): Required<Pick<StoreOptions, "onReturned" | "onExpired">> {
  return {
    onReturned({ sessionId, text, files: sent = [] }, refusal) {
      restoreDraft(drafts, sessionId, text);
      files.giveBack(sessionId, sent, refusal);
      tellReturned(i18n(), sessionId, refusal, isReadOnly(sessionId));
    },
    onExpired({ sessionId, files: unsent = [] }) {
      const { t } = i18n();
      toast.error(t("app.expired", { names: unsent.map((file) => file.name).join(", ") }), {
        description: t("app.expired.note"),
        timeout: 0,
        action: open(i18n(), sessionId),
      });
    },
  };
}
