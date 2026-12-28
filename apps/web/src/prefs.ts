import { type Folds, type ListOrder, type ListView, NO_ORDER, readView } from "@apex-hub/web-sidebar";

export interface LayoutPrefs {
  sidebar(): boolean | null;
  setSidebar(open: boolean): void;
  changes(): boolean;
  setChanges(open: boolean): void;
  folds(): Folds;
  setFolds(folds: Folds): void;
  space(): string | null;
  setSpace(spaceId: string): void;
  view(): ListView;
  setView(view: ListView): void;
  order(): ListOrder;
  setOrder(order: ListOrder): void;
  desks(): { readonly at: string; readonly all: Readonly<Record<string, unknown>> };
  setDesks(desks: string): void;
}

export interface OwnDesk {
  readonly userId: string;
  readonly window: Pick<Storage, "getItem" | "setItem">;
}

const SIDEBAR_KEY = "apex.sidebar.v1";
const CHANGES_KEY = "apex.changes.v1";
const VIEW_KEY = "apex.sidebar.view.v1";
const ORDER_KEY = "apex.sidebar.order.v1";
const OPENED_KEY = "apex.sidebar.opened.v1";
const GROUPS_KEY = "apex.groups.v1";
const SPACE_KEY = "apex.space.v1";
const DESK_KEY = "apex.desk.v1";
const GROUP_LIMIT = 200;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

export function browserPrefs(
  storage: Pick<Storage, "getItem" | "setItem">,
  own: OwnDesk | null = null,
): LayoutPrefs {
  const read = (key: string, from = storage): string | null => {
    try {
      return from.getItem(key);
    } catch {
      return null;
    }
  };
  const write = (key: string, value: string, to = storage): void => {
    try {
      to.setItem(key, value);
    } catch {
      return;
    }
  };
  const json = (key: string, from = storage): unknown => {
    try {
      return JSON.parse(read(key, from) ?? "null");
    } catch {
      return null;
    }
  };
  return {
    sidebar() {
      const raw = read(SIDEBAR_KEY);
      return raw === "open" ? true : raw === "closed" ? false : null;
    },
    setSidebar(open) {
      write(SIDEBAR_KEY, open ? "open" : "closed");
    },
    changes: () => read(CHANGES_KEY) === "open",
    setChanges(open) {
      write(CHANGES_KEY, open ? "open" : "closed");
    },
    folds() {
      return { closed: new Set(strings(json(GROUPS_KEY))), opened: new Set(strings(json(OPENED_KEY))) };
    },
    setFolds({ closed, opened }) {
      write(GROUPS_KEY, JSON.stringify([...closed].slice(-GROUP_LIMIT)));
      write(OPENED_KEY, JSON.stringify([...opened].slice(-GROUP_LIMIT)));
    },
    space() {
      const raw = read(SPACE_KEY);
      return raw !== null && /^[A-Za-z0-9_.-]{1,64}$/.test(raw) ? raw : null;
    },
    setSpace(spaceId) {
      write(SPACE_KEY, spaceId);
    },
    view() {
      return readView(json(VIEW_KEY));
    },
    setView(view) {
      write(VIEW_KEY, JSON.stringify(view));
    },
    order() {
      const kept = json(ORDER_KEY);
      if (typeof kept !== "object" || kept === null) {
        return NO_ORDER;
      }
      const rows: unknown = Reflect.get(kept, "rows");
      return {
        groups: strings(Reflect.get(kept, "groups")),
        rows: Object.fromEntries(
          Object.entries(typeof rows === "object" && rows !== null ? rows : {}).map(([key, ids]) => [
            key,
            strings(ids),
          ]),
        ),
      };
    },
    setOrder(order) {
      write(ORDER_KEY, JSON.stringify(order));
    },
    desks() {
      const key = `${DESK_KEY}:${own?.userId}`;
      const kept = own === null ? null : (json(key, own.window) ?? json(key));
      const part = (name: string): unknown =>
        typeof kept === "object" && kept !== null ? Reflect.get(kept, name) : null;
      const at = part("at");
      const all = part("all");
      return {
        at: typeof at === "string" ? at : "",
        all: typeof all === "object" && all !== null ? { ...all } : {},
      };
    },
    setDesks(desks) {
      if (own !== null) {
        const key = `${DESK_KEY}:${own.userId}`;
        write(key, desks, own.window);
        write(key, desks);
      }
    },
  };
}

export function memoryPrefs(): LayoutPrefs {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  return browserPrefs(storage, { userId: "", window: storage });
}
