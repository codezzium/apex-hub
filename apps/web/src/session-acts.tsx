import type { SessionSummary } from "@apex-hub/protocol";
import { ConfirmDialog, type I18n, problemLine, problemText, toast } from "@apex-hub/web-kit";
import { folderKey, type SidebarActions, type SidebarGroup } from "@apex-hub/web-sidebar";
import type { HubStore } from "@apex-hub/web-store";
import type { RefObject } from "react";
import type { PastPlace } from "./past-dialog";

const AT_WORK: ReadonlySet<string> = new Set([
  "busy",
  "starting",
  "waiting_answer",
  "background",
  "message_waiting",
]);

export type SessionQuestion =
  | { readonly kind: "archive"; readonly ids: readonly string[]; readonly working: number }
  | { readonly kind: "delete"; readonly id: string }
  | { readonly kind: "deleteArchived"; readonly ids: readonly string[]; readonly folder: string };

export interface ActNeeds {
  readonly store: HubStore;
  readonly said: RefObject<I18n>;
  readonly refused: (key: string) => (error: unknown) => void;
  readonly onRemoved: (ids: readonly string[]) => void;
  readonly inSpace: RefObject<(session: SessionSummary) => boolean>;
  readonly archiveShown: RefObject<boolean>;
  readonly openPast: (place: PastPlace) => void;
}

const counted = (key: string, n: number): string => `${key}.${n === 1 ? "one" : "other"}`;

export function sessionActs(needs: ActNeeds, ask: (question: SessionQuestion | null) => void) {
  const { store, said, refused, onRemoved, inSpace, archiveShown, openPast } = needs;
  const find = (id: string): SessionSummary | undefined => {
    const { sessions, archived } = store.getSnapshot();
    return sessions.get(id) ?? archived.get(id);
  };
  const nameOf = (id: string): string => {
    const title = find(id)?.title ?? "";
    return title === "" ? said.current.t("app.untitled") : title;
  };

  const bringBack = (ids: readonly string[]): void => {
    const [only = ""] = ids;
    const work = ids.length === 1 ? store.archive(only, false) : store.archiveMany(ids, false);
    work.then((result) => {
      if (result?.problem !== undefined) {
        refused("unarchive")({ detail: result.problem });
      }
    }, refused("unarchive"));
  };

  const putAway = async (ids: readonly string[]): Promise<void> => {
    const [only = ""] = ids;
    const names = ids.length === 1 ? nameOf(only) : "";
    const { done, problem } =
      ids.length === 1
        ? await store.archive(only, true).then(() => ({ done: ids, problem: undefined }))
        : await store.archiveMany(ids, true);
    const { t } = said.current;
    const undo = { action: { label: t("app.undo"), onClick: () => bringBack(done) } };
    const text =
      ids.length === 1
        ? t("app.archived.name", { title: names })
        : t(counted("app.archived", done.length), { n: done.length });
    if (problem === undefined) {
      toast.success(text, { id: "archived", ...undo });
      return;
    }
    const left = ids.length - done.length;
    toast.warning(t(counted("app.archived.left", left), { n: left }), {
      id: "archived",
      description: problemLine(problemText(said.current, { detail: problem })),
      ...(done.length === 0 ? {} : undo),
    });
  };

  const drop = async (ids: readonly string[]): Promise<void> => {
    const { done, problem } = await store.removeArchived(ids);
    onRemoved(done);
    const { t } = said.current;
    if (problem !== undefined) {
      const left = ids.length - done.length;
      toast.warning(t(counted("app.deleted.left", left), { n: left }), {
        description: problemLine(problemText(said.current, { detail: problem })),
      });
    }
  };

  const copy = (text: string, done: string): void => {
    const writing = navigator.clipboard?.writeText(text) ?? Promise.reject(new Error("no clipboard"));
    writing.then(
      () => toast.success(done, { id: "copied" }),
      () => toast.warning(said.current.t("app.copied.not"), { id: "copied", description: text }),
    );
  };

  const actions: SidebarActions = {
    pin: (id, pin) => void store.pin(id, pin).catch(refused("pin")),
    copyLink: (id) =>
      copy(`${location.origin}${location.pathname}#/s/${id}`, said.current.t("app.copied.link")),
    copyPath: (path) => copy(path, said.current.t("app.copied.path")),
    past: ({ grantId, cwd, machine }) => {
      if (grantId !== null) {
        openPast({ grantId, folder: cwd, machine });
      }
    },
    rename: (id, title) => {
      if (find(id)?.title !== title) {
        store.rename(id, title).catch(refused("rename"));
      }
    },
    mark: (id, unread) => {
      if (unread) {
        store.markUnread(id).catch(refused("unread"));
      } else {
        store.readAll([id]).catch(refused("readAll"));
      }
    },
    archive: (ids, archived) => {
      if (!archived) {
        bringBack(ids);
        return;
      }
      const working = ids.filter((id) => AT_WORK.has(find(id)?.state?.status ?? "")).length;
      if (working > 0) {
        ask({ kind: "archive", ids, working });
      } else {
        putAway(ids).catch(refused("archive"));
      }
    },
    remove: (id) => ask({ kind: "delete", id }),
    removeArchived: (group: SidebarGroup) => {
      const choose = (ids: readonly string[]): void => {
        if (ids.length === 0) {
          toast.info(said.current.t("app.archive.none", { folder: group.name }), { id: "archive:none" });
        } else {
          ask({ kind: "deleteArchived", ids, folder: group.name });
        }
      };
      if (archiveShown.current) {
        choose(group.sessions.filter(({ archived }) => archived).map(({ id }) => id));
        return;
      }
      store.loadArchived().then(() => {
        const list = [...store.getSnapshot().archived.values()];
        choose(
          list
            .filter(
              (session) =>
                folderKey({ machine: session.machineName, cwd: session.cwd }) === group.key &&
                inSpace.current(session),
            )
            .map(({ id }) => id),
        );
      }, refused("archived"));
    },
  };

  const agree = (question: SessionQuestion): void => {
    ask(null);
    if (question.kind === "archive") {
      putAway(question.ids).catch(refused("archive"));
    } else if (question.kind === "delete") {
      store.remove(question.id).then(() => onRemoved([question.id]), refused("delete"));
    } else {
      drop(question.ids).catch(refused("delete"));
    }
  };

  const words = (question: SessionQuestion): readonly [title: string, body: string, yes: string] => {
    const { t } = said.current;
    if (question.kind === "archive") {
      const { ids, working } = question;
      return ids.length === 1
        ? [t("app.ask.archive.title"), t("app.ask.archive.body"), t("app.ask.archive.yes")]
        : [
            t("app.ask.archiveMany.title", { n: ids.length }),
            t(counted("app.ask.archiveMany.body", working), { n: working }),
            t("app.ask.archive.yes"),
          ];
    }
    if (question.kind === "delete") {
      return [
        t("app.ask.delete.title"),
        t("app.ask.delete.body", { title: nameOf(question.id) }),
        t("app.ask.delete.yes"),
      ];
    }
    const n = question.ids.length;
    return [
      t(counted("app.ask.deleteArchived.title", n), { n }),
      t("app.ask.deleteArchived.body", { folder: question.folder }),
      t("app.ask.delete.yes"),
    ];
  };

  return { actions, agree, words };
}

export function SessionAsk({
  i18n,
  acts,
  question,
  onClose,
}: {
  readonly i18n: I18n;
  readonly acts: ReturnType<typeof sessionActs>;
  readonly question: SessionQuestion;
  readonly onClose: () => void;
}) {
  const [title, body, yes] = acts.words(question);
  return (
    <ConfirmDialog
      title={title}
      body={body}
      confirmLabel={yes}
      cancelLabel={i18n.t("app.cancel")}
      danger={question.kind !== "archive"}
      onConfirm={() => acts.agree(question)}
      onCancel={onClose}
    />
  );
}
