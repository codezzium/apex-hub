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
}

const SIDEBAR_KEY = "apex.sidebar.v1";
const CHANGES_KEY = "apex.changes.v1";
const VIEW_KEY = "apex.sidebar.view.v1";
const ORDER_KEY = "apex.sidebar.order.v1";
const OPENED_KEY = "apex.sidebar.opened.v1";
const GROUPS_KEY = "apex.groups.v1";
const SPACE_KEY = "apex.space.v1";
const GROUP_LIMIT = 200;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

export function browserPrefs(storage: Pick<Storage, "getItem" | "setItem">): LayoutPrefs {
  const read = (key: string): string | null => {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  };
  const write = (key: string, value: string): void => {
    try {
      storage.setItem(key, value);
    } catch {
      return;
    }
  };
  const json = (key: string): unknown => {
    try {
      return JSON.parse(read(key) ?? "null");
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
  };
}

export function memoryPrefs(): LayoutPrefs {
  const values = new Map<string, string>();
  return browserPrefs({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  });
}
