import {
  activate,
  closeTabs,
  type Desk,
  type Group,
  groupsOf,
  groupWith,
  isGroup,
  keepTab,
  LEAST_SHARE,
  newId,
  openIn,
  PANE_LEAST,
  placeDesk,
  replaced,
  type Shown,
  type Tab,
  type Target,
  tabWith,
  withGroup,
} from "./desk";

export function putTab(desk: Desk, view: Shown, { group: groupId, zone, index }: Target): Desk {
  const open = tabWith(desk, view);
  const tab: Tab = open === undefined ? { id: newId(), view, kept: true } : { ...open, kept: true };
  const from = open === undefined ? undefined : groupWith(desk, open.id);
  const target = groupsOf(desk).find((group) => group.id === groupId);
  if (target === undefined) {
    return openIn(desk, view, { kept: true });
  }
  if (from === target && (zone === "center" ? index === undefined : from.tabs.length === 1)) {
    return activate(keepTab(desk, tab.id), tab.id);
  }
  const at = index ?? target.tabs.length;
  const passed = target.tabs.slice(0, at).filter((other) => other.id === tab.id).length;
  const lone = from === target && from.tabs.length === 1;
  const cleared = open === undefined || lone ? desk : closeTabs(desk, [open.id]);
  if (zone === "center") {
    const placed = withGroup(cleared, groupId, (found) => ({
      ...found,
      tabs: lone ? [tab] : found.tabs.toSpliced(at - passed, 0, tab),
      current: tab.id,
    }));
    return { ...placed, active: groupId };
  }
  if (cleared.root === null) {
    return desk;
  }
  const stays = from === target && target.current === tab.id;
  const added: Group = { id: stays ? groupId : newId(), tabs: [tab], current: tab.id };
  const first = zone === "left" || zone === "top";
  return {
    root: replaced(cleared.root, groupId, (found) => {
      const rest = stays ? { ...found, id: newId() } : found;
      return {
        id: newId(),
        dir: zone === "left" || zone === "right" ? "row" : "col",
        ratio: 0.5,
        a: first ? added : rest,
        b: first ? rest : added,
      };
    }),
    active: added.id,
  };
}

const TERMINAL_SHARE = 0.38;

export function putTerminal(desk: Desk, view: Shown, beside: string | undefined, height: number): Desk {
  const groups = groupsOf(desk);
  const home = groups.find((group) => group.tabs.some((tab) => tab.view.kind === "terminal"));
  if (home !== undefined) {
    return putTab(desk, view, { group: home.id, zone: "center" });
  }
  const group = groups.find(({ id }) => id === beside);
  if (group === undefined) {
    return openIn(desk, view, { kept: true });
  }
  const kept = keepTab(desk, group.current);
  if (height < 2 * PANE_LEAST.h) {
    return putTab(kept, view, { group: group.id, zone: "center" });
  }
  const placed = putTab(kept, view, { group: group.id, zone: "bottom" });
  const split = placeDesk(placed).splits.find(
    ({ split: found }) => isGroup(found.b) && found.b.id === placed.active,
  );
  const share = Math.max(TERMINAL_SHARE, PANE_LEAST.h / height + 0.001);
  return split === undefined ? placed : resize(placed, split.split.id, 1 - share);
}

export function resize(desk: Desk, splitId: string, ratio: number): Desk {
  if (desk.root === null) {
    return desk;
  }
  const share = Math.min(1 - LEAST_SHARE, Math.max(LEAST_SHARE, ratio));
  const root = replaced(desk.root, splitId, (found) =>
    isGroup(found) || found.ratio === share ? found : { ...found, ratio: share },
  );
  return root === desk.root ? desk : { ...desk, root };
}
