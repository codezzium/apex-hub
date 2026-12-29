import type { RefObject } from "react";
import {
  activate,
  activeGroup,
  closeTabs,
  type Desk,
  groupsOf,
  groupWith,
  PANE_LEAST,
  type Shown,
  type Tab,
  type Target,
  tabsOf,
  tabWith,
  type Zone,
} from "./desk";
import { createCarrier, type DeskCarrier } from "./desk-carrier";
import { putTab, resize } from "./desk-moves";
import { type Change, type Desks, deskOf, focusComposer, withDesk } from "./use-desk";

export interface DeskNeeds {
  readonly box: () => HTMLElement | null;
  readonly desks: RefObject<Desks>;
  readonly change: (next: (desks: Desks) => Desks, how?: Change) => void;
  readonly set: (next: (desks: Desks) => Desks) => void;
  readonly moved: (view: Shown | undefined) => void;
  readonly keep: (tabId: string) => void;
  readonly pickedTwice: (id: string) => boolean;
  readonly rename: (sessionId: string, title: string) => void;
  readonly noRoom: () => void;
  readonly closing: (tabs: readonly Tab[]) => readonly Tab[];
}

export interface DeskActs {
  readonly onPick: (tabId: string) => void;
  readonly onKeep: (tabId: string) => void;
  readonly onClose: (tabIds: readonly string[]) => void;
  readonly onPut: (tabId: string, target: Target) => void;
  readonly onSplit: (tabId: string, zone: Zone) => void;
  readonly onBeside: (sessionId: string) => void;
  readonly onRename: (sessionId: string, title: string) => void;
  readonly onShare: (splitId: string, ratio: number) => void;
  readonly carrier: DeskCarrier;
}

export function createActs(needs: DeskNeeds): DeskActs {
  const { box, desks, change, set, moved } = needs;
  const now = (): Desk => deskOf(desks.current);
  const viewOf = (tabId: string): Shown | undefined => tabsOf(now()).find((tab) => tab.id === tabId)?.view;
  const on =
    (work: (desk: Desk) => Desk) =>
    (all: Desks): Desks =>
      withDesk(all, all.at, work(deskOf(all)));
  const put = (view: Shown, target: Target): void => {
    moved(view);
    change(
      on((desk) => putTab(desk, view, target)),
      { still: true, after: focusComposer },
    );
  };
  const hasRoom = (groupId: string, zone: Zone): boolean => {
    const pane = box()?.querySelector(`[data-pane="${groupId}"]`);
    const across = zone === "left" || zone === "right";
    const { clientWidth = 0, clientHeight = 0 } = pane ?? {};
    const room = across ? clientWidth / 2 >= PANE_LEAST.w : clientHeight / 2 >= PANE_LEAST.h;
    if (zone !== "center" && !room) {
      needs.noRoom();
      return false;
    }
    return true;
  };
  return {
    onPick(tabId) {
      moved(viewOf(tabId));
      change(
        on((desk) => activate(desk, tabId)),
        { after: focusComposer },
      );
      if (needs.pickedTwice(tabId)) {
        needs.keep(tabId);
      }
    },
    onKeep: needs.keep,
    onClose(tabIds) {
      const ids = needs.closing(tabsOf(now()).filter((tab) => tabIds.includes(tab.id))).map(({ id }) => id);
      if (ids.length > 0) {
        moved(undefined);
        change(
          on((desk) => closeTabs(desk, ids)),
          { after: focusComposer },
        );
      }
    },
    onPut(tabId, target) {
      const view = viewOf(tabId);
      if (view !== undefined) {
        put(view, target);
      }
    },
    onSplit(tabId, zone) {
      const view = viewOf(tabId);
      const group = groupWith(now(), tabId)?.id;
      if (view !== undefined && group !== undefined && hasRoom(group, zone)) {
        put(view, { group, zone });
      }
    },
    onBeside(id) {
      const desk = now();
      const view: Shown = { kind: "session", id };
      const other = groupsOf(desk).find((group) => group.id !== desk.active)?.id;
      const active = activeGroup(desk);
      const alone = active === undefined || (active.tabs.length === 1 && tabWith(desk, view) !== undefined);
      if (other !== undefined) {
        put(view, { group: other, zone: "center" });
      } else if (alone || hasRoom(desk.active, "right")) {
        put(view, { group: desk.active, zone: alone ? "center" : "right" });
      }
    },
    onRename: needs.rename,
    onShare: (splitId, ratio) => set(on((desk) => resize(desk, splitId, ratio))),
    carrier: createCarrier(
      box,
      (view, { group, zone, index }) => {
        const from = groupWith(now(), tabWith(now(), view)?.id ?? "");
        return from?.id !== group || (from.tabs.length > 1 && !(zone === "center" && index === undefined));
      },
      put,
    ),
  };
}
