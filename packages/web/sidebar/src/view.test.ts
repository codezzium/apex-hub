import { describe, expect, test } from "bun:test";
import type { SidebarSession, SidebarStatus } from "./rows";
import {
  arrange,
  DEFAULT_VIEW,
  folderNames,
  isDefault,
  type ListOrder,
  type ListView,
  NO_ORDER,
  readView,
  statusSection,
} from "./view";

const row = (id: string, over: Partial<SidebarSession> = {}): SidebarSession => ({
  id,
  title: id,
  gist: "",
  status: "ready",
  unread: false,
  looping: false,
  updatedAt: 10,
  createdAt: 1,
  archived: false,
  pin: null,
  machine: "dev-box",
  cwd: "/home/dev/shop",
  grantId: "g1",
  ...over,
});

const drawn = (
  sessions: readonly SidebarSession[],
  view: Partial<ListView> = {},
  { order = NO_ORDER, query = "", currentId = null as string | null } = {},
): string[] =>
  arrange({ sessions, view: { ...DEFAULT_VIEW, ...view }, order, query, currentId }).map(
    ({ kind, name, sessions: rows }) =>
      `${kind === "folder" ? name : `<${kind}>`}: ${rows.map(({ id }) => id).join(" ")}`,
  );

const infra = { cwd: "/srv/infra" };

describe("which sessions are shown", () => {
  const list = [
    row("a", { updatedAt: 9 }),
    row("old", { archived: true, updatedAt: 99 }),
    row("gone", { archived: true, ...infra }),
  ];

  test("only active ones at first, only the archive, or all with the archive last", () => {
    expect(drawn(list)).toEqual(["shop: a"]);
    expect(drawn(list, { show: "archived" })).toEqual(["shop: old", "infra: gone"]);
    expect(drawn(list, { show: "all" })).toEqual(["shop: a old", "infra: gone"]);
  });

  test("without active first the archive stands where its time puts it", () => {
    expect(drawn(list, { show: "all", activeFirst: false })).toEqual(["shop: old a", "infra: gone"]);
    const late = [...list, row("late", { archived: true, updatedAt: 500, ...infra })];
    expect(drawn(late, { show: "all" })).toEqual(["shop: a old", "infra: late gone"]);
    expect(drawn(late, { show: "all", activeFirst: false })).toEqual(["infra: late gone", "shop: old a"]);
  });

  test("unread and working can be asked for together, and the open session stays", () => {
    const some = [
      row("read", { updatedAt: 5 }),
      row("new", { unread: true, updatedAt: 4 }),
      row("busy", { status: "busy", updatedAt: 3 }),
      row("both", { status: "background", unread: true, updatedAt: 2 }),
      row("asks", { status: "waiting", updatedAt: 1 }),
    ];
    expect(drawn(some, { unread: true })).toEqual(["shop: new both asks"]);
    expect(drawn(some, { working: true })).toEqual(["shop: busy both"]);
    expect(drawn(some, { unread: true, working: true })).toEqual(["shop: both"]);
    expect(drawn(some, { unread: true, working: true }, { currentId: "read" })).toEqual(["shop: read both"]);
  });

  test("the search looks at the name, the whole path, the machine and the id", () => {
    const some = [
      row("s_1", { title: "İndirim ışığı" }),
      row("s_2", { title: "Images", ...infra, machine: "build" }),
    ];
    const find = (query: string) => drawn(some, {}, { query }).join(" | ");
    expect(find("INDIRIM isigi")).toBe("shop: s_1");
    expect(find("home/dev")).toBe("shop: s_1");
    expect(find("srv IMAGES")).toBe("infra: s_2");
    expect(find("build")).toBe("infra: s_2");
    expect(find("s_1")).toBe("shop: s_1");
    expect(find("yok")).toBe("");
  });

  test("one machine", () => {
    const some = [row("a"), row("b", { machine: "build" })];
    expect(drawn(some, { machine: "build" })).toEqual(["shop: b"]);
  });
});

describe("the order", () => {
  const list = [
    row("a", { updatedAt: 1, createdAt: 9 }),
    row("b", { updatedAt: 5, createdAt: 2 }),
    row("c", { updatedAt: 3, createdAt: 20, ...infra }),
  ];

  test("by the last message or by the start, for rows and folders", () => {
    expect(drawn(list)).toEqual(["shop: b a", "infra: c"]);
    expect(drawn(list, { sort: "created" })).toEqual(["infra: c", "shop: a b"]);
  });

  test("by hand, with new ones on top", () => {
    const order: ListOrder = {
      groups: ["dev-box\u0000/srv/infra", "dev-box\u0000/home/dev/shop"],
      rows: { "dev-box\u0000/home/dev/shop": ["a", "b"] },
    };
    expect(drawn(list, { sort: "manual" }, { order })).toEqual(["infra: c", "shop: a b"]);
    const more = [...list, row("new", { updatedAt: 0 }), row("x", { cwd: "/new", updatedAt: 0 })];
    expect(drawn(more, { sort: "manual" }, { order })).toEqual(["new: x", "infra: c", "shop: new a b"]);
    expect(drawn(list, {}, { order })).toEqual(["shop: b a", "infra: c"]);
  });

  test("a pin in the folder stays there on top and lifts the folder, the other pin leaves it", () => {
    const pinned = [
      ...list,
      row("in", { pin: "folder", updatedAt: 0, ...infra }),
      row("top", { pin: "all" }),
    ];
    expect(drawn(pinned)).toEqual(["<pinned>: top", "infra: in c", "shop: b a"]);
  });

  test("loops stand apart before the pins, archived ones do not", () => {
    const some = [
      row("a"),
      row("loop", { looping: true, pin: "all" }),
      row("done", { looping: true, archived: true }),
      row("pin", { pin: "all" }),
    ];
    expect(drawn(some, { show: "all" })).toEqual(["<loops>: loop", "<pinned>: pin", "shop: a done"]);
  });

  test("a folder whose sessions all stand apart keeps its place for a new one, unless something is filtered", () => {
    const some = [row("a"), row("pin", { pin: "all", ...infra })];
    expect(drawn(some)).toEqual(["<pinned>: pin", "shop: a", "infra: "]);
    expect(drawn(some, {}, { query: "pin" })).toEqual(["<pinned>: pin"]);
    expect(drawn(some, { machine: "dev-box" })).toEqual(["<pinned>: pin", "shop: a"]);
  });
});

describe("by status", () => {
  test("every status has its section", () => {
    const expected: Readonly<Record<SidebarStatus, string>> = {
      waiting: "waiting",
      limited: "waiting",
      busy: "working",
      background: "working",
      held: "working",
      ready: "other",
      stopped: "other",
      failed: "other",
      offline: "other",
    };
    for (const [status, section] of Object.entries(expected) as [SidebarStatus, string][]) {
      expect([status, statusSection(row("a", { status }))]).toEqual([status, section as never]);
    }
    expect(statusSection(row("a", { unread: true }))).toBe("unread");
    expect(statusSection(row("a", { looping: true, unread: true }))).toBe("working");
    expect(statusSection(row("a", { status: "waiting", archived: true }))).toBe("archived");
  });

  test("the sections come in this order, and the archive starts closed", () => {
    const some = [
      row("other"),
      row("gone", { archived: true }),
      row("new", { unread: true }),
      row("busy", { status: "busy" }),
      row("asks", { status: "waiting" }),
      row("pin", { pin: "all", updatedAt: 99 }),
    ];
    const view: ListView = { ...DEFAULT_VIEW, layout: "status", show: "all" };
    expect(drawn(some, view)).toEqual([
      "<waiting>: asks",
      "<working>: busy",
      "<unread>: new",
      "<other>: pin other",
      "<archived>: gone",
    ]);
    const open = (currentId: string | null) =>
      arrange({ sessions: some, view, order: NO_ORDER, query: "", currentId }).at(-1)?.startsOpen;
    expect([open(null), open("gone")]).toEqual([false, true]);
  });
});

describe("folders", () => {
  test("two with the same last name show what tells them apart", () => {
    const names = folderNames([
      { machine: "m", cwd: "/home/dev/a/web" },
      { machine: "m", cwd: "/home/dev/b/web/" },
      { machine: "other", cwd: "/x/web" },
      { machine: "m", cwd: "/" },
      { machine: "m", cwd: "~" },
    ]);
    expect([...names.values()]).toEqual(["a/web", "b/web", "web", "/", "~"]);
  });

  test("one with archived sessions only starts closed, and new sessions use the newest open access", () => {
    const list = [
      row("a", { grantId: null, updatedAt: 9 }),
      row("b", { grantId: "g2", updatedAt: 3 }),
      row("c", { grantId: "g3", updatedAt: 5 }),
      row("old", { archived: true, ...infra }),
    ];
    const groups = arrange({
      sessions: list,
      view: { ...DEFAULT_VIEW, show: "all" },
      order: NO_ORDER,
      query: "",
      currentId: null,
    });
    expect(groups.map(({ name, startsOpen, grantId }) => [name, startsOpen, grantId])).toEqual([
      ["shop", true, "g3"],
      ["infra", false, "g1"],
    ]);
  });
});

test("what the browser kept is read with care", () => {
  for (const junk of [null, "x", 5, [], { layout: "x", sort: 3, activeFirst: "no", show: "?", machine: 4 }]) {
    expect(isDefault(readView(junk))).toBe(true);
  }
  const kept: ListView = {
    layout: "status",
    sort: "manual",
    activeFirst: false,
    show: "all",
    unread: true,
    working: true,
    machine: "build",
  };
  expect(readView(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
  expect(isDefault(kept)).toBe(false);
});
