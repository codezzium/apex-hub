export type View =
  | { readonly kind: "none" }
  | { readonly kind: "new" }
  | { readonly kind: "accounts" }
  | { readonly kind: "machines" }
  | { readonly kind: "team" }
  | { readonly kind: "admin"; readonly path: string }
  | { readonly kind: "session"; readonly id: string }
  | { readonly kind: "terminal"; readonly id: string };

export type Shown = Exclude<View, { readonly kind: "none" }>;

export interface Place {
  readonly grantId: string;
  readonly cwd: string;
}

export interface About {
  readonly title?: string;
  readonly place?: Place;
}

export interface Tab extends About {
  readonly id: string;
  readonly view: Shown;
  readonly kept: boolean;
}

export interface Group {
  readonly id: string;
  readonly tabs: readonly Tab[];
  readonly current: string;
}

export interface Split {
  readonly id: string;
  readonly dir: "row" | "col";
  readonly ratio: number;
  readonly a: Branch;
  readonly b: Branch;
}

export type Branch = Group | Split;

export interface Desk {
  readonly root: Branch | null;
  readonly active: string;
}

export type Zone = "center" | "left" | "right" | "top" | "bottom";

export interface Target {
  readonly group: string;
  readonly zone: Zone;
  readonly index?: number;
}

export interface Spot {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const NONE: View = { kind: "none" };
export const EMPTY_DESK: Desk = { root: null, active: "" };
export const LEAST_SHARE = 0.1;
const MOST_TABS = 40;
const DEEPEST = 8;

export function viewFromHash(hash: string): View {
  if (hash === "#/accounts") {
    return { kind: "accounts" };
  }
  if (hash === "#/machines") {
    return { kind: "machines" };
  }
  if (hash === "#/team") {
    return { kind: "team" };
  }
  const admin = /^#\/admin((?:\/[A-Za-z0-9_.-]{1,64}){0,2})\/?$/.exec(hash);
  if (admin !== null) {
    return { kind: "admin", path: admin[1] ?? "" };
  }
  const [, kind, id] = /^#\/([st])\/([A-Za-z0-9_.-]{1,64})$/.exec(hash) ?? [];
  return id === undefined ? NONE : { kind: kind === "t" ? "terminal" : "session", id };
}

export function hashOf(view: View): string {
  switch (view.kind) {
    case "session":
      return `#/s/${view.id}`;
    case "terminal":
      return `#/t/${view.id}`;
    case "admin":
      return `#/admin${view.path}`;
    case "accounts":
    case "machines":
    case "team":
      return `#/${view.kind}`;
    default:
      return "";
  }
}

export const newId = (): string => Math.random().toString(36).slice(2, 10);
export const isGroup = (branch: Branch): branch is Group => "tabs" in branch;

export const sameView = (a: View, b: View): boolean =>
  a.kind === b.kind && (!("id" in a) || ("id" in b && a.id === b.id));

const onlyTerminals = (group: Group): boolean => group.tabs.every(({ view }) => view.kind === "terminal");

function gather(branch: Branch | null, found: Group[]): Group[] {
  if (branch !== null) {
    if (isGroup(branch)) {
      found.push(branch);
    } else {
      gather(branch.a, found);
      gather(branch.b, found);
    }
  }
  return found;
}

export const groupsOf = (desk: Desk): Group[] => gather(desk.root, []);
export const tabsOf = (desk: Desk): Tab[] => groupsOf(desk).flatMap((group) => group.tabs);
export const currentOf = (group: Group): Tab | undefined =>
  group.tabs.find((tab) => tab.id === group.current);
export const activeGroup = (desk: Desk): Group | undefined =>
  groupsOf(desk).find((group) => group.id === desk.active);

export function activeTab(desk: Desk): Tab | undefined {
  const group = activeGroup(desk);
  return group === undefined ? undefined : currentOf(group);
}

export const activeView = (desk: Desk): View => activeTab(desk)?.view ?? NONE;
export const groupWith = (desk: Desk, tabId: string): Group | undefined =>
  groupsOf(desk).find((group) => group.tabs.some((tab) => tab.id === tabId));
export const tabWith = (desk: Desk, view: View): Tab | undefined =>
  tabsOf(desk).find((tab) => sameView(tab.view, view));

export function replaced(branch: Branch, id: string, make: (found: Branch) => Branch): Branch {
  if (branch.id === id) {
    return make(branch);
  }
  if (isGroup(branch)) {
    return branch;
  }
  const a = replaced(branch.a, id, make);
  const b = replaced(branch.b, id, make);
  return a === branch.a && b === branch.b ? branch : { ...branch, a, b };
}

export function withGroup(desk: Desk, id: string, change: (group: Group) => Group): Desk {
  if (desk.root === null) {
    return desk;
  }
  const root = replaced(desk.root, id, (found) => (isGroup(found) ? change(found) : found));
  return root === desk.root ? desk : { ...desk, root };
}

function without(branch: Branch, ids: ReadonlySet<string>): Branch | null {
  if (!isGroup(branch)) {
    const a = without(branch.a, ids);
    const b = without(branch.b, ids);
    return a === null ? b : b === null ? a : a === branch.a && b === branch.b ? branch : { ...branch, a, b };
  }
  const tabs = branch.tabs.filter((tab) => !ids.has(tab.id));
  if (tabs.length === branch.tabs.length) {
    return branch;
  }
  if (tabs.length === 0) {
    return null;
  }
  if (!ids.has(branch.current)) {
    return { ...branch, tabs };
  }
  const at = branch.tabs.findIndex((tab) => tab.id === branch.current);
  const left = (tab: Tab): boolean => !ids.has(tab.id);
  const next = branch.tabs.slice(at).find(left) ?? branch.tabs.slice(0, at).findLast(left);
  return { ...branch, tabs, current: next?.id ?? "" };
}

export function closeTabs(desk: Desk, ids: Iterable<string>): Desk {
  if (desk.root === null) {
    return desk;
  }
  const root = without(desk.root, new Set(ids));
  if (root === desk.root) {
    return desk;
  }
  const before = groupsOf(desk).findIndex((group) => group.id === desk.active);
  const groups = gather(root, []);
  const active = groups.some((group) => group.id === desk.active)
    ? desk.active
    : (groups[Math.min(Math.max(0, before), groups.length - 1)]?.id ?? "");
  return { root, active };
}

export const activate = (desk: Desk, tabId: string): Desk => {
  const group = groupWith(desk, tabId);
  if (group === undefined) {
    return desk;
  }
  const shown =
    group.current === tabId ? desk : withGroup(desk, group.id, (found) => ({ ...found, current: tabId }));
  return shown.active === group.id ? shown : { ...shown, active: group.id };
};

export const activateGroup = (desk: Desk, groupId: string): Desk =>
  desk.active === groupId || !groupsOf(desk).some((group) => group.id === groupId)
    ? desk
    : { ...desk, active: groupId };

function changeTab(desk: Desk, tabId: string, change: (tab: Tab) => Tab): Desk {
  const group = groupWith(desk, tabId);
  return group === undefined
    ? desk
    : withGroup(desk, group.id, (found) => {
        const tabs = found.tabs.map((tab) => (tab.id === tabId ? change(tab) : tab));
        return tabs.every((tab, at) => tab === found.tabs[at]) ? found : { ...found, tabs };
      });
}

export const keepTab = (desk: Desk, tabId: string): Desk =>
  changeTab(desk, tabId, (tab) => (tab.kept ? tab : { ...tab, kept: true }));

export function openIn(
  desk: Desk,
  view: Shown,
  {
    kept = false,
    instead,
    behind = false,
  }: { readonly kept?: boolean; readonly instead?: string; readonly behind?: boolean } = {},
): Desk {
  const open = tabWith(desk, view);
  if (open !== undefined) {
    const known = changeTab(desk, open.id, (tab) =>
      hashOf(tab.view) === hashOf(view) && (tab.kept || !kept)
        ? tab
        : { ...tab, view, kept: tab.kept || kept },
    );
    const shown = behind ? known : activate(known, open.id);
    return instead === undefined || instead === open.id ? shown : closeTabs(shown, [instead]);
  }
  const tab: Tab = { id: newId(), view, kept };
  const home = instead === undefined ? undefined : groupWith(desk, instead);
  if (home !== undefined) {
    return withGroup(desk, home.id, (found) => ({
      ...found,
      tabs: found.tabs.map((other) => (other.id === instead ? tab : other)),
      current: found.current === instead ? tab.id : found.current,
    }));
  }
  const settled = activeGroup(desk) ?? groupsOf(desk)[0];
  const group =
    settled !== undefined && view.kind !== "terminal" && onlyTerminals(settled)
      ? (groupsOf(desk).find((other) => !onlyTerminals(other)) ?? settled)
      : settled;
  if (group === undefined) {
    const id = newId();
    return { root: { id, tabs: [tab], current: tab.id }, active: id };
  }
  const old = behind ? undefined : group.tabs.find((other) => !other.kept);
  const tabs =
    old === undefined
      ? group.tabs.toSpliced(group.tabs.findIndex((other) => other.id === group.current) + 1, 0, tab)
      : group.tabs.map((other) => (other === old ? tab : other));
  const current = behind ? group.current : tab.id;
  return { ...withGroup(desk, group.id, (found) => ({ ...found, tabs, current })), active: group.id };
}

export interface Placed {
  readonly groups: readonly { readonly group: Group; readonly spot: Spot }[];
  readonly splits: readonly { readonly split: Split; readonly spot: Spot }[];
}

export function placeDesk(desk: Desk): Placed {
  const groups: { group: Group; spot: Spot }[] = [];
  const splits: { split: Split; spot: Spot }[] = [];
  const place = (branch: Branch, spot: Spot): void => {
    if (isGroup(branch)) {
      groups.push({ group: branch, spot });
      return;
    }
    splits.push({ split: branch, spot });
    const { x, y, w, h } = spot;
    if (branch.dir === "row") {
      place(branch.a, { x, y, w: w * branch.ratio, h });
      place(branch.b, { x: x + w * branch.ratio, y, w: w * (1 - branch.ratio), h });
    } else {
      place(branch.a, { x, y, w, h: h * branch.ratio });
      place(branch.b, { x, y: y + h * branch.ratio, w, h: h * (1 - branch.ratio) });
    }
  };
  if (desk.root !== null) {
    place(desk.root, { x: 0, y: 0, w: 1, h: 1 });
  }
  return { groups, splits };
}

export type TellsAbout = (view: Shown) => About | undefined;

interface PackedTab extends About {
  readonly at: string;
  readonly kept: boolean;
}

export function packDesk(desk: Desk, about: TellsAbout): unknown {
  const pack = (branch: Branch): unknown => {
    if (isGroup(branch)) {
      const tabs = branch.tabs.flatMap((tab): PackedTab[] => {
        const at = hashOf(tab.view);
        const { title = tab.title, place = tab.place } = about(tab.view) ?? {};
        return at === ""
          ? []
          : [
              {
                at,
                kept: tab.kept,
                ...(title === undefined ? {} : { title }),
                ...(place === undefined ? {} : { place }),
              },
            ];
      });
      const current = currentOf(branch);
      return {
        tabs,
        current: current === undefined ? "" : hashOf(current.view),
        ...(branch.id === desk.active ? { active: true } : {}),
      };
    }
    return { dir: branch.dir, ratio: branch.ratio, a: pack(branch.a), b: pack(branch.b) };
  };
  return desk.root === null ? null : pack(desk.root);
}

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;

function readPlace(value: unknown): Place | null {
  const [grantId, cwd] = [field(value, "grantId"), field(value, "cwd")];
  return typeof grantId === "string" && typeof cwd === "string" ? { grantId, cwd } : null;
}

export function readDesk(value: unknown): Desk {
  const seen = new Set<string>();
  let active = "";
  const read = (part: unknown, depth: number): Branch | null => {
    const tabs = field(part, "tabs");
    if (Array.isArray(tabs)) {
      const kept: Tab[] = [];
      for (const entry of tabs) {
        const at = field(entry, "at");
        const view = viewFromHash(typeof at === "string" ? at : "");
        const name = "id" in view ? `${view.kind} ${view.id}` : view.kind;
        if (view.kind !== "none" && !seen.has(name) && seen.size < MOST_TABS) {
          seen.add(name);
          const title = field(entry, "title");
          const place = readPlace(field(entry, "place"));
          kept.push({
            id: newId(),
            view,
            kept: field(entry, "kept") === true,
            ...(typeof title === "string" ? { title } : {}),
            ...(place === null ? {} : { place }),
          });
        }
      }
      const [first] = kept;
      if (first === undefined) {
        return null;
      }
      const wanted = field(part, "current");
      const group: Group = {
        id: newId(),
        tabs: kept,
        current: (kept.find((tab) => hashOf(tab.view) === wanted) ?? first).id,
      };
      if (active === "" || field(part, "active") === true) {
        active = group.id;
      }
      return group;
    }
    const dir = field(part, "dir");
    const ratio = field(part, "ratio");
    if ((dir !== "row" && dir !== "col") || depth >= DEEPEST) {
      return null;
    }
    const a = read(field(part, "a"), depth + 1);
    const b = read(field(part, "b"), depth + 1);
    if (a === null || b === null) {
      return a ?? b;
    }
    const share = typeof ratio === "number" && ratio >= LEAST_SHARE && ratio <= 1 - LEAST_SHARE ? ratio : 0.5;
    return { id: newId(), dir, ratio: share, a, b };
  };
  const root = read(value, 0);
  return root === null ? EMPTY_DESK : { root, active };
}

export const PANE_LEAST = { w: 304, h: 224 } as const;
const NARROW_PANE = 736;
const PANE_REM = 22;
const ROOMY_REM = 76;

export interface PaneSpot {
  readonly group: Group;
  readonly spot: Spot;
  readonly tabs: readonly Tab[];
}

export interface Layout {
  readonly panes: readonly PaneSpot[];
  readonly splits: Placed["splits"];
  readonly bars: boolean;
}

const WHOLE: Spot = { x: 0, y: 0, w: 1, h: 1 };

export function fitsIn(desk: Desk, width: number, height: number): boolean {
  return placeDesk(desk).groups.every(
    ({ spot }) =>
      (spot.w === 1 || spot.w * width >= PANE_LEAST.w) && (spot.h === 1 || spot.h * height >= PANE_LEAST.h),
  );
}

export const narrowPanes = (desk: Desk, width: number, apart: boolean): string[] =>
  placeDesk(desk).groups.flatMap(({ group, spot }) =>
    (apart ? spot.w : 1) * width <= NARROW_PANE ? [group.id] : [],
  );

export function layOut(
  desk: Desk,
  { apart, bars }: { readonly apart: boolean; readonly bars: boolean },
): Layout {
  const { groups, splits } = placeDesk(desk);
  const all = groups.flatMap(({ group }) => group.tabs);
  const shown = bars && all.length > 1;
  if (apart) {
    return {
      panes: groups.map(({ group, spot }) => ({ group, spot, tabs: group.tabs })),
      splits,
      bars: shown,
    };
  }
  const active = activeGroup(desk);
  return {
    panes: active === undefined ? [] : [{ group: active, spot: WHOLE, tabs: all }],
    splits: [],
    bars: shown,
  };
}

const columnsIn = (branch: Branch): number =>
  isGroup(branch)
    ? 1
    : branch.dir === "row"
      ? columnsIn(branch.a) + columnsIn(branch.b)
      : Math.max(columnsIn(branch.a), columnsIn(branch.b));

export function roomForDock(desk: Desk, side: number): number {
  const need = side + PANE_REM * (desk.root === null ? 1 : columnsIn(desk.root));
  const wide = need / 0.68;
  const dock = Math.min(44, Math.max(24, wide * 0.32));
  return Math.max(ROOMY_REM, Math.ceil(need + dock));
}
