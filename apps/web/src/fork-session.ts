import { type DraftPort, type ForkFrom, restoreDraft } from "@apex-hub/web-chat";
import { type I18n, toast, withSign } from "@apex-hub/web-kit";
import type { HubStore } from "@apex-hub/web-store";
import type { RefObject } from "react";
import type { Move } from "./chat-pane";
import type { View } from "./desk";
import { feedLoaded } from "./feed-loaded";

const AT_WORK =
  '.dialog, [role="menu"]:not([data-closed]), [role="listbox"]:not([data-closed]), .topbar-title-input';
const COPYING = new WeakMap<HubStore, Set<string>>();

export async function forkSession(
  {
    store,
    said,
    moves,
    drafts,
    go,
    refused,
    sessionId,
    title: name,
  }: {
    readonly store: HubStore;
    readonly said: RefObject<I18n>;
    readonly moves: RefObject<number>;
    readonly drafts: DraftPort | undefined;
    readonly go: (view: View, move?: Move) => void;
    readonly refused: (key: string) => (error: unknown) => void;
    readonly sessionId: string;
    readonly title: string;
  },
  at?: ForkFrom,
): Promise<void> {
  const copying = COPYING.get(store) ?? new Set<string>();
  if (copying.has(sessionId)) {
    return;
  }
  COPYING.set(store, copying.add(sessionId));
  const from = moves.current;
  const written = drafts?.read(sessionId);
  const title = said.current.t("app.fork.title", { title: name });
  const copy = async (): Promise<string> => {
    const { session, text } = await store.fork(sessionId, { title, ...at });
    if (drafts !== undefined && text !== null && text !== "") {
      restoreDraft(drafts, session.id, text);
    }
    await feedLoaded(store, session.id);
    return session.id;
  };
  try {
    const id = await withSign(copy(), () => {
      const sign = toast.loading(said.current.t("app.fork.running"));
      return () => toast.dismiss(sign);
    });
    const open = (): void => go({ kind: "session", id }, { kept: true });
    const wentOn =
      moves.current !== from ||
      drafts?.read(sessionId) !== written ||
      document.querySelector(AT_WORK) !== null;
    if (!wentOn) {
      open();
    } else {
      const { t } = said.current;
      toast.success(t("app.fork.ready", { title }), {
        action: { label: t("app.expired.open"), onClick: open },
      });
    }
  } catch (error) {
    refused("fork")(error);
  } finally {
    copying.delete(sessionId);
  }
}
