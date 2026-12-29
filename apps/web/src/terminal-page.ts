import { localAddress, type Previews, PreviewsSchema } from "@apex-hub/protocol";
import { doorOf, previewLink } from "@apex-hub/web-chat/preview-link";
import { type I18n, isSmall, type TellFailure, toast } from "@apex-hub/web-kit";
import type { HubStore } from "@apex-hub/web-store";
import { type Beside, newTerminalId, Seats, type TerminalGuess } from "@apex-hub/web-terminal";
import type { RefObject } from "react";
import {
  type About,
  activate,
  activeGroup,
  activeView,
  closeTabs,
  type Desk,
  groupsOf,
  groupWith,
  openIn,
  type Shown,
  type Tab,
  tabsOf,
  tabWith,
} from "./desk";
import { putTerminal } from "./desk-moves";
import { type AskTerminals, terminalPort } from "./terminal-port";
import { type Change, type Desks, deskOf, focusComposer, withDesk } from "./use-desk";

export * from "@apex-hub/web-terminal";
export { TerminalRoom } from "./terminal-room";

const LINKS_MS = 5 * 60_000;

export interface AskedClose {
  readonly id: string;
  readonly name: string;
}

export interface TerminalTab extends About {
  readonly title: string;
  readonly onNew: () => void;
  readonly onWish: (wish: "full" | "keys" | "copy" | "paste") => void;
  readonly onList: () => void;
}

export interface TerminalNeeds {
  readonly ask: AskTerminals;
  readonly store: HubStore;
  readonly said: RefObject<I18n>;
  readonly desks: RefObject<Desks>;
  readonly moves: RefObject<number>;
  readonly box: RefObject<HTMLElement | null>;
  readonly change: (next: (desks: Desks) => Desks, how?: Change) => void;
  readonly fail: TellFailure;
  readonly preview: ((op: string, args: object) => Promise<unknown>) | undefined;
  readonly lastChat: RefObject<string | null>;
}

export interface TerminalActs {
  readonly seats: Seats;
  onAsk: (asked: AskedClose) => void;
  onList: () => void;
  show(terminalId: string): void;
  openFor(sessionId: string): void;
  openNew(terminalId: string): void;
  openInstead(terminalId: string): void;
  closing(tabs: readonly Tab[]): readonly Tab[];
  close(terminalId: string): void;
  closeSurely(terminalId: string): void;
  keepOpen(terminalId: string): void;
  leave(): void;
}

const show = (id: string): Shown => ({ kind: "terminal", id });

const made = new WeakMap<TerminalNeeds, TerminalActs>();

export function actsFor(needs: TerminalNeeds): TerminalActs {
  const known = made.get(needs) ?? createTerminalActs(needs);
  made.set(needs, known);
  return known;
}

function createTerminalActs(needs: TerminalNeeds): TerminalActs {
  const { desks, moves, change, said, store } = needs;
  const sessionOf = (id: string) =>
    store.getSnapshot().sessions.get(id) ?? store.getSnapshot().archived.get(id);
  const sessionOn = (grantId: string): string | null =>
    [...store.getSnapshot().sessions.values()].find((session) => session.grantId === grantId)?.id ?? null;
  const port = terminalPort(needs.ask);
  const now = (): Desk => deskOf(desks.current);
  const on =
    (work: (desk: Desk) => Desk) =>
    (all: Desks): Desks =>
      withDesk(all, all.at, work(deskOf(all)));
  const links = new Map<string, { readonly at: number; readonly known: Previews }>();

  const failed = (what: string) => (error: unknown) => needs.fail(said.current.t(what), error);
  const dropTab = (id: string): void => {
    const was = activeView(now());
    const mine = was.kind === "terminal" && was.id === id;
    change(
      (all) => ({
        at: all.at,
        all: Object.fromEntries(
          Object.entries(all.all).map(([space, desk]) => {
            const tab = tabWith(desk, show(id));
            return [space, tab === undefined ? desk : closeTabs(desk, [tab.id])];
          }),
        ),
      }),
      { keep: "replace", ...(mine ? { after: focusComposer } : {}) },
    );
  };
  const place = (id: string, near: string | undefined): void => {
    moves.current += 1;
    if (isSmall()) {
      change(on((desk) => openIn(desk, show(id))));
      return;
    }
    const pane = near === undefined ? null : needs.box.current?.querySelector(`[data-pane="${near}"]`);
    change(
      on((desk) => putTerminal(desk, show(id), near, pane?.clientHeight ?? 0)),
      { still: true, after: focusComposer },
    );
  };
  const start = (beside: Beside, guess: TerminalGuess, near: string | undefined): void => {
    const id = newTerminalId();
    seats.begin(id, beside, guess);
    place(id, near);
  };
  const linksOf = async (grantId: string): Promise<Previews | null> => {
    const old = links.get(grantId);
    if (old !== undefined && performance.now() - old.at < LINKS_MS) {
      return old.known;
    }
    const sessionId = sessionOn(grantId);
    if (sessionId === null || needs.preview === undefined) {
      return null;
    }
    const known = PreviewsSchema.parse(await needs.preview("state", { sessionId, here: location.origin }));
    links.set(grantId, { at: performance.now(), known });
    return known;
  };
  const openWeb = (address: string): void => {
    if (/^https?:\/\//i.test(address)) {
      window.open(address, "_blank", "noopener,noreferrer");
    }
  };

  const seats = new Seats({
    port,
    touch: matchMedia("(pointer: coarse)").matches,
    host: {
      leave: () => acts.leave(),
      typed: () => {
        moves.current += 1;
      },
      over: dropTab,
      copied: (ok) => {
        if (!ok) {
          toast.info(said.current.t("term.notCopied"), { id: "term:copy" });
        }
      },
      web: (id, address) => {
        const grantId = seats.names().get(id)?.grantId;
        if (localAddress(address) === null || grantId === undefined) {
          openWeb(address);
          return;
        }
        linksOf(grantId).then(
          (known) => {
            const link = known === null ? null : previewLink(known, address);
            openWeb(link === null ? address : doorOf(link));
          },
          () => openWeb(address),
        );
      },
      opened: (id, kept) => {
        if (!kept) {
          toast.info(said.current.t("term.loose"), { id: "term:loose" });
        }
        const grantId = seats.names().get(id)?.grantId;
        if (grantId !== undefined) {
          linksOf(grantId).catch(() => undefined);
        }
      },
    },
  });

  const acts: TerminalActs = {
    seats,
    onAsk: () => undefined,
    onList: () => undefined,
    openFor(sessionId) {
      const at = sessionOf(sessionId);
      if (at === undefined) {
        return;
      }
      const desk = now();
      const chat = tabWith(desk, { kind: "session", id: sessionId });
      const near = chat === undefined ? activeGroup(desk)?.id : groupWith(desk, chat.id)?.id;
      const from = moves.current;
      seats
        .refresh()
        .catch(() => seats.list)
        .then((items) => {
          if (moves.current !== from) {
            return;
          }
          const here = items.filter(({ grantId, home }) => grantId === at.grantId && home === at.cwd);
          const open = tabsOf(now()).flatMap(({ view }) => (view.kind === "terminal" ? [view.id] : []));
          const known = here.find(({ id }) => open.includes(id)) ?? here.at(-1);
          if (known === undefined) {
            start({ sessionId }, at, near);
          } else if (tabWith(now(), show(known.id)) === undefined) {
            place(known.id, near);
          } else {
            acts.show(known.id);
          }
        });
    },
    openNew(terminalId) {
      const home = tabWith(now(), show(terminalId));
      const guess = seats.names().get(terminalId) ?? { grantId: "", cwd: "", machineName: "" };
      start({ terminalId }, guess, home === undefined ? undefined : groupWith(now(), home.id)?.id);
    },
    openInstead(terminalId) {
      const old = tabWith(now(), show(terminalId));
      const known = seats.names().get(terminalId);
      const at = known === undefined ? old?.place : { grantId: known.grantId, cwd: known.home };
      if (at === undefined) {
        toast.info(said.current.t("term.gone"), { id: "term:gone" });
        dropTab(terminalId);
        return;
      }
      const id = newTerminalId();
      seats.begin(id, at, { ...at, machineName: known?.machineName ?? "" });
      moves.current += 1;
      change(
        on((desk) =>
          openIn(desk, show(id), { kept: !isSmall(), ...(old === undefined ? {} : { instead: old.id }) }),
        ),
        { still: true, after: focusComposer },
      );
    },
    show(terminalId) {
      const tab = tabWith(now(), show(terminalId));
      if (tab === undefined) {
        place(terminalId, activeGroup(now())?.id);
        return;
      }
      moves.current += 1;
      change(
        on((all) => activate(all, tab.id)),
        { after: focusComposer },
      );
    },
    closing(tabs) {
      return tabs.filter(({ view }) => {
        if (view.kind !== "terminal") {
          return true;
        }
        const { id } = view;
        if (seats.isOver(id)) {
          return true;
        }
        const { busy = false, name = null } = seats.names().get(id) ?? {};
        port.close(id, false).then(({ busy: running }) => {
          if (running !== null) {
            acts.onAsk({ id, name: running });
            return;
          }
          if (busy) {
            dropTab(id);
          }
          seats.forget(id);
        }, failed("term.close"));
        return !(busy && name !== null);
      });
    },
    close(terminalId) {
      const tab = tabWith(now(), show(terminalId)) ?? {
        id: "",
        view: show(terminalId),
        kept: true,
      };
      if (acts.closing([tab]).length > 0) {
        dropTab(terminalId);
      }
    },
    closeSurely(terminalId) {
      port.close(terminalId, true).then(() => seats.forget(terminalId), failed("term.close"));
      dropTab(terminalId);
    },
    keepOpen(terminalId) {
      if (tabWith(now(), show(terminalId)) === undefined) {
        place(terminalId, activeGroup(now())?.id);
      }
    },
    leave() {
      const desk = now();
      const chat = needs.lastChat.current;
      const tab =
        (chat === null ? undefined : tabWith(desk, { kind: "session", id: chat })) ??
        groupsOf(desk)
          .flatMap((group) => group.tabs.filter(({ id }) => id === group.current))
          .find(({ view }) => view.kind === "session");
      if (tab !== undefined) {
        moves.current += 1;
        change(
          on((all) => activate(all, tab.id)),
          { after: focusComposer },
        );
      }
    },
  };
  return acts;
}
