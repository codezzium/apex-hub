import type { FileRef } from "@apex-hub/core-transcript";
import {
  type GrantSummary,
  SEND_TEXT_LIMIT,
  type SessionItem,
  type SpaceSummary,
  type TakenBack,
  type UploadedFile,
  type UserSettings,
} from "@apex-hub/protocol";
import {
  type AnswerDetail,
  type ChatOptions,
  type ChatPlaces,
  ChatView,
  type DraftPort,
  type FarPrompts,
  type FileActions,
  type FilePort,
  type Fix,
  type ForkFrom,
  type HubSlashCommand,
  type MachineFilePort,
  type McpPort,
  type OlderState,
  type RewindPort,
  restoreDraft,
  type WorktreePort,
} from "@apex-hub/web-chat";
import { type I18n, reasonText, type TellFailure, toast, toastProblem, withSign } from "@apex-hub/web-kit";
import { type Feed, type HubSnapshot, type HubStore, thinkingOf } from "@apex-hub/web-store";
import { SearchX, SquarePen } from "lucide-react";
import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ClaudeAsks } from "./claude-asks";
import type { CommandsSource } from "./commands";
import type { View } from "./desk";
import { saveFile } from "./downloads";
import { CHAT_PANELS, LATER_PAGES } from "./late";
import type { PastPlace } from "./past-dialog";
import { useSeen } from "./reading";
import { tellReturned } from "./returned";
import type { sessionActs } from "./session-acts";
import { usageLine } from "./usage-line";
import {
  chatAccount,
  chatSession,
  keepIds,
  modelNames,
  textOfOps,
  type VisibleItems,
  visibleFrom,
} from "./view-model";

export type Panel = { readonly sessionId: string } & (
  | { readonly kind: "servers"; readonly port: McpPort }
  | { readonly kind: "changes"; readonly port: WorktreePort }
  | { readonly kind: "file"; readonly port: MachineFilePort; readonly file: FileRef }
  | {
      readonly kind: "rewind";
      readonly port: RewindPort;
      readonly messageId: string;
      readonly said: string;
      readonly onFork: () => void;
    }
);

export interface Move {
  readonly keep?: "replace" | "push";
  readonly from?: string | null;
  readonly kept?: boolean;
  readonly instead?: View;
  readonly focus?: boolean;
  readonly asked?: number;
}

const NO_ITEMS: readonly SessionItem[] = [];

export function useNow(intervalMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (intervalMs === null) {
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function useVisibleItems(items: readonly SessionItem[] = NO_ITEMS): readonly SessionItem[] {
  const last = useRef<VisibleItems>({ source: NO_ITEMS, visible: NO_ITEMS });
  return useMemo(() => {
    last.current = visibleFrom(last.current, items);
    return last.current.visible;
  }, [items]);
}

function usePending(feed: Feed | undefined): ReadonlySet<string> {
  const last = useRef<ReadonlySet<string>>(new Set());
  const pending = feed?.state?.pending;
  return useMemo(() => {
    last.current = keepIds(
      last.current,
      (pending ?? []).map((request) => request.requestId),
    );
    return last.current;
  }, [pending]);
}

function useHub<T>(store: HubStore, pick: (hub: HubSnapshot) => T): T {
  return useSyncExternalStore(store.subscribe, () => pick(store.getSnapshot()));
}

export function Notice({
  icon,
  title,
  body,
  action,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly body: string;
  readonly action?: ReactNode;
}) {
  return (
    <section className="notice-view">
      <div className="log-empty">
        {icon}
        <strong>{title}</strong>
        <span>{body}</span>
        {action}
      </div>
    </section>
  );
}

export type LatePageName = "accounts" | "later" | "spaces" | "panels" | "desk" | "terminal";

export interface ChatShell {
  readonly i18n: I18n;
  readonly store: HubStore;
  readonly said: RefObject<I18n>;
  readonly moves: RefObject<number>;
  readonly live: boolean;
  readonly away: boolean;
  readonly clock: number;
  readonly names: ReadonlyMap<string, string>;
  readonly settings: UserSettings;
  readonly grants: readonly GrantSummary[] | null;
  readonly spaces: readonly SpaceSummary[] | null;
  readonly panels: ReturnType<typeof CHAT_PANELS.ready>;
  readonly places: ChatPlaces;
  readonly drafts: DraftPort | undefined;
  readonly files: FilePort | undefined;
  readonly asks: ClaudeAsks | undefined;
  readonly commands: CommandsSource | undefined;
  readonly go: (view: View, move?: Move) => void;
  readonly fail: TellFailure;
  readonly refused: (key: string) => (error: unknown) => void;
  readonly unread: (key: string) => (error: unknown) => void;
  readonly withPage: (name: LatePageName, then: () => void) => void;
  readonly act: (run: (acts: ReturnType<typeof sessionActs>) => void) => void;
  readonly openPanel: (panel: Panel) => void;
  readonly openPast: (place: PastPlace) => void;
  readonly openMachinesFrom: (sessionId: string) => void;
  readonly addAccount: () => void;
  readonly startNew: () => void;
  readonly toggleSidebar: () => void;
  readonly openSettings: () => void;
  readonly openTerminal: ((sessionId: string) => void) | undefined;
}

export interface PaneDock {
  readonly open: boolean;
  readonly onToggle: () => void;
}

export const ChatPane = memo(function ChatPane({
  shell,
  sessionId,
  here,
  dock,
}: {
  readonly shell: ChatShell;
  readonly sessionId: string;
  readonly here: boolean;
  readonly dock: PaneDock | null;
}) {
  const { i18n, store, said, moves, live, clock, names, settings, grants, spaces, panels } = shell;
  const { drafts, files, asks, commands } = shell;
  const { go, fail, refused, unread, withPage, act, openPanel, openPast } = shell;
  const feed = useHub(store, (hub) => hub.feeds.get(sessionId));
  const outgoing = useHub(store, (hub) => hub.outgoing.get(sessionId));
  const summary = useHub(store, (hub) => hub.sessions.get(sessionId) ?? hub.archived.get(sessionId));
  const accounts = useHub(store, (hub) => hub.accounts);
  const catalogs = useHub(store, (hub) => hub.catalogs);
  const sidebarLoaded = useHub(store, (hub) => hub.sidebarLoaded);
  const onFollow = useSeen(store, sessionId, summary, feed, here);
  const past = feed?.past ?? null;
  const items = useVisibleItems(past === null ? feed?.items : past.items);
  const pending = usePending(feed);
  const status = feed?.state?.status ?? summary?.state?.status;
  const ticking = thinkingOf(feed?.items ?? NO_ITEMS, status, 0) !== null;
  const tick = useNow(ticking ? 1000 : null);
  const thinking = useMemo(
    () => thinkingOf(feed?.items ?? NO_ITEMS, status, tick),
    [feed?.items, status, tick],
  );
  const untitled = i18n.t("app.untitled");
  const missing = summary === undefined && sidebarLoaded && feed?.denied !== true;
  useEffect(() => {
    if (missing) {
      store.lookup(sessionId).catch(unread("session"));
    }
  }, [store, missing, sessionId, unread]);
  const onLoadNewer = useCallback(() => void store.loadNewer(sessionId), [store, sessionId]);
  const onLeavePast = useCallback(() => store.leavePast(sessionId), [store, sessionId]);
  const onLoadOlder = useCallback(() => void store.loadOlder(sessionId), [store, sessionId]);
  const onSend = useCallback(
    (text: string, sent: readonly UploadedFile[]) => {
      moves.current += 1;
      return store.send(sessionId, text, sent);
    },
    [store, moves, sessionId],
  );
  const summaryGrant = summary?.grantId;
  const summaryCwd = summary?.cwd;
  const summaryMachine = summary?.machineName;
  const summaryTitle = summary === undefined || summary.title === "" ? untitled : summary.title;
  const onHubCommand = useCallback(
    (name: HubSlashCommand, args: string) => {
      if (summaryGrant === undefined || summaryCwd === undefined) {
        return;
      }
      if (name === "clear") {
        const asked = moves.current;
        store
          .create({ grantId: summaryGrant, cwd: summaryCwd, ...(args === "" ? {} : { title: args }) })
          .then(
            (created) =>
              go(
                { kind: "session", id: created.id },
                { kept: true, instead: { kind: "session", id: sessionId }, focus: true, asked },
              ),
            refused("create"),
          );
        return;
      }
      const machine = summaryMachine ?? "";
      if (name === "resume") {
        openPast({ grantId: summaryGrant, folder: summaryCwd, machine, query: args });
      } else if (commands !== undefined) {
        withPage("later", () => LATER_PAGES.ready()?.updateClaude(said, commands, sessionId, machine));
      }
    },
    [
      sessionId,
      summaryGrant,
      summaryCwd,
      summaryMachine,
      store,
      said,
      moves,
      go,
      refused,
      commands,
      openPast,
      withPage,
    ],
  );
  const giveBack = useCallback(
    ({ opIds, text: told }: TakenBack): void => {
      const text = told ?? textOfOps(store.getSnapshot().feeds.get(sessionId)?.items ?? NO_ITEMS, opIds);
      if (drafts !== undefined && text !== "") {
        restoreDraft(drafts, sessionId, text);
      }
    },
    [store, drafts, sessionId],
  );
  const onFork = useCallback(
    async (at?: ForkFrom): Promise<void> => {
      const from = { store, said, moves, drafts, go, refused, sessionId, title: summaryTitle };
      withPage("later", () => void LATER_PAGES.ready()?.forkSession(from, at));
    },
    [store, moves, said, sessionId, summaryTitle, drafts, go, refused, withPage],
  );
  const onServers = useCallback(() => {
    if (asks !== undefined) {
      openPanel({ sessionId, kind: "servers", port: asks.mcp(sessionId) });
    }
  }, [asks, sessionId, openPanel]);
  const { openTerminal } = shell;
  const onTerminal = useMemo(
    () => (openTerminal === undefined ? undefined : () => openTerminal(sessionId)),
    [openTerminal, sessionId],
  );
  const worktree = useMemo(() => asks?.worktree(sessionId) ?? null, [asks, sessionId]);
  const openChanges = useCallback(() => {
    if (worktree !== null) {
      openPanel({ sessionId, kind: "changes", port: worktree });
    }
  }, [worktree, sessionId, openPanel]);
  const download = useCallback(
    async (path: string, beside?: string): Promise<void> => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      if (asks === undefined) {
        return;
      }
      try {
        saveFile(
          await withSign(asks.offer(sessionId, path, beside), () => {
            const sign = toast.loading(said.current.t("app.download.running", { name }));
            return () => toast.dismiss(sign);
          }),
        );
      } catch (error) {
        fail(said.current.t("app.did.download", { name }), error);
      }
    },
    [asks, said, sessionId, fail],
  );
  const fileActions = useMemo<FileActions | undefined>(
    () =>
      asks === undefined
        ? undefined
        : {
            view: (file) =>
              openPanel({
                sessionId,
                kind: "file",
                file,
                port: {
                  look: (path, beside) => asks.look(sessionId, path, beside),
                  download: (path) => download(path),
                },
              }),
            download: ({ path, beside }) => void download(path, beside),
          },
    [asks, sessionId, download, openPanel],
  );
  const farPrompts = useMemo<FarPrompts | undefined>(
    () =>
      asks === undefined
        ? undefined
        : {
            find: asks.promptAbove,
            go: (id, seq) => {
              moves.current += 1;
              const from = moves.current;
              withSign(
                store.goTo(id, { seq }, () => moves.current === from),
                () => {
                  const sign = toast.loading(said.current.t("app.find.running"));
                  return () => toast.dismiss(sign);
                },
              ).catch(refused("find"));
            },
          },
    [asks, store, moves, said, refused],
  );
  const onRewind = useCallback(
    (messageId: string, told: string) => {
      if (asks !== undefined) {
        const port = asks.rewind(sessionId, messageId);
        openPanel({
          sessionId,
          kind: "rewind",
          port,
          messageId,
          said: told,
          onFork: () => void onFork({ messageId }),
        });
      }
    },
    [asks, sessionId, openPanel, onFork],
  );
  const onInterrupt = useCallback(() => {
    store.interrupt(sessionId).then((result) => {
      giveBack(result);
      if (result.failed !== undefined) {
        toastProblem(said.current.t("app.did.interrupt"), reasonText(said.current, result.failed));
      }
    }, refused("interrupt"));
  }, [store, said, sessionId, giveBack, refused]);
  const onStop = useCallback(() => {
    store.stop(sessionId).then(giveBack, refused("stop"));
  }, [store, sessionId, giveBack, refused]);
  const onTakeBack = useCallback(
    (messageId?: string, drop = false): Promise<void> =>
      store.takeBack(sessionId, messageId).then(drop ? () => undefined : giveBack, refused("takeBack")),
    [store, sessionId, giveBack, refused],
  );
  const orTell = useCallback(
    (key: string, work: Promise<void>): Promise<void> =>
      work.catch((error: unknown) => {
        refused(key)(error);
        throw error;
      }),
    [refused],
  );
  const onSendNow = useCallback(
    (messageId: string) => orTell("sendNow", store.sendNow(sessionId, messageId)),
    [store, sessionId, orTell],
  );
  const onUntold = useCallback(
    (from: string, error: unknown) =>
      tellReturned(said.current, from, error, store.getSnapshot().sessions.get(from)?.readOnly === true),
    [store, said],
  );
  const onStopTask = useCallback(
    (taskId: string) => orTell("stopTask", store.stopTask(sessionId, taskId)),
    [store, sessionId, orTell],
  );
  const onBackground = useCallback(
    (toolUseId: string) => orTell("toBackground", store.toBackground(sessionId, toolUseId)),
    [store, sessionId, orTell],
  );
  const onAnswer = useCallback(
    (requestId: string, allow: boolean, detail?: AnswerDetail) =>
      orTell("answer", store.answer(sessionId, requestId, allow, detail)),
    [store, sessionId, orTell],
  );
  const onOptions = useCallback(
    ({ fileMode, ...options }: ChatOptions) => {
      if (fileMode !== undefined) {
        store.setFileMode(sessionId, fileMode).catch(refused("options"));
        return;
      }
      store.setOptions(sessionId, options).then((later) => {
        if (later !== undefined) {
          const { t } = said.current;
          toast.info(t("app.options.later"), {
            id: "options:later",
            description: t("app.options.later.when"),
          });
        }
      }, refused("options"));
    },
    [store, said, sessionId, refused],
  );
  const onRename = useCallback(
    (title: string) => void store.rename(sessionId, title).catch(refused("rename")),
    [store, sessionId, refused],
  );
  const onArchive = useCallback(
    (archived: boolean) => act(({ actions }) => actions.archive([sessionId], archived)),
    [act, sessionId],
  );
  const onDelete = useCallback(() => act(({ actions }) => actions.remove(sessionId)), [act, sessionId]);
  useEffect(() => {
    if (!live) {
      return;
    }
    const look = (): void => store.lookOutside(sessionId);
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [store, sessionId, live]);
  const takeOutside = useCallback(async (): Promise<void> => {
    await CHAT_PANELS.ready()?.takeOutside({ i18n: said, refused, take: () => store.takeOutside(sessionId) });
  }, [store, said, sessionId, refused]);
  const onOutside = useCallback(() => withPage("panels", () => void takeOutside()), [withPage, takeOutside]);
  const onUnread = useCallback(
    () => void store.markUnread(sessionId).catch(refused("unread")),
    [store, sessionId, refused],
  );
  const onAccount = useCallback(
    (accountMode: string) => void store.chooseAccount(sessionId, accountMode).catch(refused("account")),
    [store, sessionId, refused],
  );
  const { addAccount, openMachinesFrom, startNew } = shell;
  const onFix = useCallback(
    (fix: Fix) => {
      switch (fix) {
        case "accounts":
          go({ kind: "accounts" }, { from: sessionId });
          return;
        case "addAccount":
          addAccount();
          return;
        case "machines":
          openMachinesFrom(sessionId);
          return;
        case "newSession":
          startNew();
          return;
        case "updateClaude":
          onHubCommand("update-claude", "");
          return;
      }
    },
    [go, openMachinesFrom, addAccount, startNew, onHubCommand, sessionId],
  );
  const olderSeq = past === null ? feed?.olderSeq : past.olderSeq;
  const olderLoads = past === null ? feed?.loadingOlder === true : past.loading.older;
  const older: OlderState = olderLoads ? "loading" : olderSeq != null ? "more" : "none";
  const state = feed?.state ?? summary?.state ?? null;
  const grantId = summary?.grantId ?? null;
  const mode = state?.accountMode ?? "auto";
  const active = state?.activeAccountId ?? null;
  const account = useMemo(
    () => (grantId === null ? null : chatAccount({ grantId, mode, active }, accounts, names, clock)),
    [grantId, mode, active, accounts, names, clock],
  );
  const limits = useMemo(() => usageLine(i18n, accounts, active, clock), [i18n, accounts, active, clock]);
  const feedState = feed?.state;
  const models = catalogs.get(sessionId);
  const named = useMemo(
    () =>
      models !== undefined || grantId === null
        ? undefined
        : modelNames({ ...store.getSnapshot(), catalogs }, grantId),
    [store, models, catalogs, grantId],
  );
  const chatGrant = grants?.find((grant) => grant.id === grantId);
  const member = spaces?.find((entry) => entry.id === summary?.spaceId)?.role === "member";
  const session = useMemo(
    () =>
      summary === undefined
        ? null
        : chatSession(
            summary,
            feedState,
            pending,
            thinking,
            untitled,
            account,
            models,
            named,
            chatGrant,
            member,
            limits,
          ),
    [summary, feedState, pending, thinking, untitled, account, models, named, chatGrant, member, limits],
  );
  const outsideSeen = (feedState ?? summary?.state)?.outside;
  const catalogKey = `${mode}|${active ?? ""}|${state?.modelsAt ?? ""}|${state?.appliedModel ?? ""}`;
  useEffect(() => {
    if (live) {
      store.loadModels(sessionId, catalogKey).catch(() => undefined);
    }
  }, [store, sessionId, catalogKey, live]);
  const unknownActive = active !== null && accounts !== null && !names.has(active);
  useEffect(() => {
    if (unknownActive && live) {
      store.loadAccounts().catch(unread("accounts"));
    }
  }, [store, unknownActive, live, unread]);
  const PreviewLinks = panels?.PreviewLinks;
  const links = useMemo(
    () =>
      PreviewLinks === undefined || asks === undefined ? null : (
        <PreviewLinks key={sessionId} i18n={i18n} sessionId={sessionId} ask={asks.preview} />
      ),
    [PreviewLinks, asks, sessionId, i18n],
  );
  if (session === null) {
    return feed?.denied !== true ? null : (
      <Notice
        icon={<SearchX className="icon" />}
        title={i18n.t("app.gone.title")}
        body={i18n.t("app.gone.body")}
        action={
          <button type="button" className="btn btn-primary" onClick={startNew}>
            <SquarePen className="icon-sm" />
            {i18n.t("sidebar.new")}
          </button>
        }
      />
    );
  }
  return (
    <ChatView
      i18n={i18n}
      session={session}
      items={items}
      places={shell.places}
      {...(feed === undefined ? {} : { drafts: feed.drafts })}
      {...(outgoing === undefined ? {} : { outgoing })}
      offline={!live}
      away={shell.away}
      loaded={feed?.loaded ?? false}
      older={older}
      onLoadOlder={onLoadOlder}
      newer={past === null ? "none" : past.loading.newer ? "loading" : "more"}
      place={feed?.place ?? 0}
      onLoadNewer={onLoadNewer}
      onLeavePast={onLeavePast}
      {...(feed?.target == null ? {} : { target: feed.target })}
      onSend={onSend}
      {...(drafts === undefined ? {} : { composerDrafts: drafts })}
      {...(files === undefined ? {} : { files })}
      fileDefault={settings.fileMode}
      maxText={SEND_TEXT_LIMIT}
      onInterrupt={onInterrupt}
      onStopTask={onStopTask}
      onBackground={onBackground}
      onStop={onStop}
      onTakeBack={onTakeBack}
      onUntold={onUntold}
      onAnswer={onAnswer}
      onToggleSidebar={shell.toggleSidebar}
      onOptions={onOptions}
      onRename={onRename}
      onArchive={onArchive}
      onUnread={onUnread}
      onOutside={onOutside}
      outside={
        outsideSeen === undefined || panels === null ? null : (
          <panels.OutsideCard
            key={`outside ${sessionId}`}
            i18n={i18n}
            seen={outsideSeen}
            onTake={takeOutside}
          />
        )
      }
      links={links}
      onFork={onFork}
      onSendNow={onSendNow}
      {...(asks === undefined ? {} : { mentions: asks, outputs: asks, onServers, onRewind })}
      {...(worktree === null ? {} : { onChanges: dock?.onToggle ?? openChanges })}
      {...(dock === null ? {} : { changesOpen: dock.open })}
      {...(onTerminal === undefined ? {} : { onTerminal })}
      {...(fileActions === undefined ? {} : { fileActions })}
      {...(farPrompts === undefined ? {} : { farPrompts })}
      onFollow={onFollow}
      onDelete={onDelete}
      onAccount={onAccount}
      chatWidth={settings.chatWidth}
      sendKey={settings.sendKey}
      ideas={settings.ideas === "on"}
      {...(panels === null
        ? {}
        : {
            contextPanel: panels.ContextPanel,
            outputView: panels.TaskOutputView,
            formCard: panels.FormCard,
            modePanel: panels.ModePanel,
            fileMenu: panels.FileMenu,
            pictureView: panels.PictureView,
            pinnedPrompt: panels.PinnedPrompt,
          })}
      accountsLoaded={accounts !== null}
      onSettings={shell.openSettings}
      onFix={onFix}
      {...(commands === undefined ? {} : { slashCommands: commands })}
      onHubCommand={onHubCommand}
    />
  );
});
