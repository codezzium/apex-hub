import { isWorking, type SidebarSession } from "./rows";

export const LAYOUTS = ["project", "status"] as const;
export const SORTS = ["recent", "created", "manual"] as const;
export const SHOWS = ["all", "active", "archived"] as const;

export interface ListView {
  readonly layout: (typeof LAYOUTS)[number];
  readonly sort: (typeof SORTS)[number];
  readonly activeFirst: boolean;
  readonly show: (typeof SHOWS)[number];
  readonly unread: boolean;
  readonly working: boolean;
  readonly machine: string | null;
}

export const DEFAULT_VIEW: ListView = {
  layout: "project",
  sort: "recent",
  activeFirst: true,
  show: "active",
  unread: false,
  working: false,
  machine: null,
};

const oneOf = <T extends string>(choices: readonly T[], value: unknown, fallback: T): T =>
  choices.find((choice) => choice === value) ?? fallback;

export function readView(value: unknown): ListView {
  const kept: Partial<Record<keyof ListView, unknown>> =
    typeof value === "object" && value !== null ? value : {};
  return {
    layout: oneOf(LAYOUTS, kept.layout, DEFAULT_VIEW.layout),
    sort: oneOf(SORTS, kept.sort, DEFAULT_VIEW.sort),
    activeFirst: kept.activeFirst !== false,
    show: oneOf(SHOWS, kept.show, DEFAULT_VIEW.show),
    unread: kept.unread === true,
    working: kept.working === true,
    machine: typeof kept.machine === "string" ? kept.machine : null,
  };
}

export const isDefault = (view: ListView): boolean =>
  JSON.stringify(readView(view)) === JSON.stringify(DEFAULT_VIEW);

export const hides = ({ show, unread, working, machine }: ListView): boolean =>
  show === "archived" || unread || working || machine !== null;

export interface ListOrder {
  readonly groups: readonly string[];
  readonly rows: Readonly<Record<string, readonly string[]>>;
}

export const NO_ORDER: ListOrder = { groups: [], rows: {} };

export const STATUSES = ["waiting", "working", "unread", "other", "archived"] as const;
export type StatusSection = (typeof STATUSES)[number];

export function statusSection({
  archived,
  status,
  looping,
  unread,
}: Pick<SidebarSession, "archived" | "status" | "looping" | "unread">): StatusSection {
  if (archived) {
    return "archived";
  }
  if (status === "waiting" || status === "limited") {
    return "waiting";
  }
  if (isWorking({ status }) || status === "held" || looping) {
    return "working";
  }
  return unread ? "unread" : "other";
}

export type GroupKind = "folder" | "loops" | "pinned" | StatusSection;

export interface SidebarGroup {
  readonly key: string;
  readonly kind: GroupKind;
  readonly name: string;
  readonly machine: string;
  readonly cwd: string;
  readonly grantId: string | null;
  readonly band: string;
  readonly sessions: readonly SidebarSession[];
  readonly startsOpen: boolean;
}

export const fold = (text: string): string =>
  text
    .replace(/[İIı]/g, "i")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}+/gu, "");

export const machinesOf = (sessions: readonly SidebarSession[]): readonly string[] =>
  [...new Set(sessions.map(({ machine }) => machine))].sort((a, b) => a.localeCompare(b));

export const folderKey = ({ machine, cwd }: Pick<SidebarSession, "machine" | "cwd">): string =>
  `${machine}\u0000${cwd}`;

export const rowBand = ({ pin, archived }: SidebarSession, activeFirst: boolean, inFolder: boolean): string =>
  `${inFolder && pin === "folder"}|${activeFirst && archived}`;

function groupedBy<T, K>(list: readonly T[], keyOf: (item: T) => K): ReadonlyMap<K, readonly T[]> {
  const groups = new Map<K, T[]>();
  for (const item of list) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [item]);
    } else {
      group.push(item);
    }
  }
  return groups;
}

const partsOf = (path: string): readonly string[] => path.split(/[\\/]+/).filter((part) => part !== "");

export function folderNames(
  folders: readonly Pick<SidebarSession, "machine" | "cwd">[],
): ReadonlyMap<string, string> {
  const alike = groupedBy(folders, ({ machine, cwd }) => `${machine}\u0000${partsOf(cwd).at(-1) ?? ""}`);
  const names = new Map<string, string>();
  for (const group of alike.values()) {
    const paths = group.map(({ cwd }) => partsOf(cwd));
    group.forEach((folder, at) => {
      const own = paths[at] ?? [];
      const tail = (parts: readonly string[], size: number): string => parts.slice(-size).join("/");
      let size = 1;
      while (
        size < own.length &&
        paths.some((other, index) => index !== at && tail(other, size) === tail(own, size))
      ) {
        size += 1;
      }
      names.set(folderKey(folder), own.length === 0 ? folder.cwd : tail(own, size));
    });
  }
  return names;
}

function matcher(view: ListView, query: string, currentId: string | null) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return (session: SidebarSession): boolean => {
    if (view.show !== "all" && session.archived !== (view.show === "archived")) {
      return false;
    }
    if (view.machine !== null && session.machine !== view.machine) {
      return false;
    }
    const section = statusSection(session);
    if (
      session.id !== currentId &&
      ((view.unread && !session.unread && section !== "waiting") ||
        (view.working && section !== "working" && !session.looping))
    ) {
      return false;
    }
    const text = fold(`${session.title} ${session.cwd} ${session.machine} ${session.id}`);
    return words.every((word) => text.includes(word));
  };
}

const ranksOf = (ids: readonly string[] = []): ReadonlyMap<string, number> =>
  new Map(ids.map((id, index) => [id, index]));

const byRank = (ranks: ReadonlyMap<string, number>, a: string, b: string): number =>
  (ranks.get(a) ?? -1) - (ranks.get(b) ?? -1);

const first = (a: boolean, b: boolean): number => Number(b) - Number(a);

const compare = (...steps: readonly number[]): number => steps.find((step) => step !== 0) ?? 0;

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function rowOrder(view: ListView, order: readonly string[] | undefined, inFolder: boolean) {
  const ranks = ranksOf(order);
  const at = (session: SidebarSession): number =>
    view.sort === "created" ? session.createdAt : session.updatedAt;
  return (a: SidebarSession, b: SidebarSession): number =>
    compare(
      inFolder ? first(a.pin === "folder", b.pin === "folder") : 0,
      view.activeFirst ? first(!a.archived, !b.archived) : 0,
      view.sort === "manual" ? byRank(ranks, a.id, b.id) : 0,
      at(b) - at(a),
      b.createdAt - a.createdAt,
      byName(a.id, b.id),
    );
}

export interface ListInput {
  readonly sessions: readonly SidebarSession[];
  readonly view: ListView;
  readonly order: ListOrder;
  readonly query: string;
  readonly currentId: string | null;
}

export function arrange({ sessions, view, order, query, currentId }: ListInput): readonly SidebarGroup[] {
  const matching = sessions.filter(matcher(view, query, currentId));
  const holdsCurrent = (rows: readonly SidebarSession[]): boolean => rows.some(({ id }) => id === currentId);
  const mixed = (kind: GroupKind, rows: readonly SidebarSession[], startsOpen = true): SidebarGroup[] =>
    rows.length === 0
      ? []
      : [
          {
            key: `:${kind}`,
            kind,
            name: "",
            machine: "",
            cwd: "",
            grantId: null,
            band: "",
            sessions: rows.toSorted(rowOrder(view, order.rows[`:${kind}`], false)),
            startsOpen,
          },
        ];
  if (view.layout === "status") {
    const sections = groupedBy(matching, statusSection);
    return STATUSES.flatMap((status) => {
      const rows = sections.get(status) ?? [];
      return mixed(status, rows, status !== "archived" || holdsCurrent(rows));
    });
  }
  const loops = matching.filter((session) => session.looping && !session.archived);
  const apart = new Set(loops);
  const pinned = matching.filter((session) => session.pin === "all" && !apart.has(session));
  for (const session of pinned) {
    apart.add(session);
  }
  const shown = groupedBy(
    matching.filter((session) => !apart.has(session)),
    folderKey,
  );
  const whole = query.trim() === "" && !hides(view);
  const emptied = new Set(whole ? [...apart].map(folderKey) : []);
  const all = groupedBy(sessions, folderKey);
  const names = folderNames([...all.values()].flatMap(([any]) => any ?? []));
  const ranks = ranksOf(order.groups);
  const folders = [...all].flatMap(([key, members]) => {
    const rows = shown.get(key) ?? [];
    const [any] = members;
    if (any === undefined || (rows.length === 0 && !emptied.has(key))) {
      return [];
    }
    const active = members.some((session) => !session.archived);
    const pins = members.some((session) => session.pin === "folder");
    const latest = Math.max(
      ...members.map((session) => (view.sort === "created" ? session.createdAt : session.updatedAt)),
    );
    const writable = members.filter((session) => session.grantId !== null);
    const newest = writable.reduce<SidebarSession | null>(
      (best, session) => (best === null || session.updatedAt >= best.updatedAt ? session : best),
      null,
    );
    const group: SidebarGroup = {
      key,
      kind: "folder",
      name: names.get(key) ?? any.cwd,
      machine: any.machine,
      cwd: any.cwd,
      grantId: newest?.grantId ?? null,
      band: `${pins}|${view.activeFirst && active}`,
      sessions: rows.toSorted(rowOrder(view, order.rows[key], true)),
      startsOpen: active || pins || holdsCurrent(rows),
    };
    return [{ group, active, pins, latest }];
  });
  folders.sort((a, b) =>
    compare(
      first(a.pins, b.pins),
      view.activeFirst ? first(a.active, b.active) : 0,
      view.sort === "manual" ? byRank(ranks, a.group.key, b.group.key) : 0,
      b.latest - a.latest,
      byName(a.group.key, b.group.key),
    ),
  );
  return [...mixed("loops", loops), ...mixed("pinned", pinned), ...folders.map(({ group }) => group)];
}

export function namesOf(sessions: readonly SidebarSession[]): ReadonlyMap<string, string> {
  const names = folderNames([...groupedBy(sessions, folderKey).values()].flatMap(([any]) => any ?? []));
  return new Map(sessions.map((session) => [session.id, names.get(folderKey(session)) ?? session.cwd]));
}
