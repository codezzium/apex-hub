import { describe, expect, test } from "bun:test";
import {
  activate,
  activeTab,
  activeView,
  closeTabs,
  type Desk,
  EMPTY_DESK,
  groupsOf,
  groupWith,
  hashOf,
  keepTab,
  openIn,
  packDesk,
  placeDesk,
  readDesk,
  type Shown,
  tabsOf,
  tabWith,
  type Zone,
} from "./desk";
import { putTab, resize } from "./desk-moves";

const s = (id: string): Shown => ({ kind: "session", id });
const kept = (...ids: string[]): Desk =>
  ids.reduce((desk, id) => openIn(desk, s(id), { kept: true }), EMPTY_DESK);
const idOf = (desk: Desk, id: string): string => tabWith(desk, s(id))?.id ?? "?";
const groupOf = (desk: Desk, id: string): string => groupWith(desk, idOf(desk, id))?.id ?? "?";
const put = (desk: Desk, id: string, beside: string, zone: Zone, index?: number): Desk =>
  putTab(desk, s(id), { group: groupOf(desk, beside), zone, ...(index === undefined ? {} : { index }) });
const drawn = (desk: Desk): string =>
  groupsOf(desk)
    .map(
      (group) =>
        `${group.id === desk.active ? "*" : ""}${group.tabs
          .map((tab) => {
            const name = tab.view.kind === "session" ? tab.view.id : tab.view.kind;
            return `${tab.id === group.current ? `[${name}]` : name}${tab.kept ? "" : "~"}`;
          })
          .join(" ")}`,
    )
    .join(" | ");

describe("opening", () => {
  test("a look replaces the last look, a kept tab stays", () => {
    let desk = openIn(EMPTY_DESK, s("a"));
    desk = openIn(desk, s("b"));
    expect(drawn(desk)).toBe("*[b]~");
    desk = openIn(keepTab(desk, idOf(desk, "b")), s("c"));
    expect(drawn(desk)).toBe("*b [c]~");
    expect(drawn(openIn(desk, { kind: "accounts" }))).toBe("*b [accounts]~");
  });

  test("an open one is shown where it is, in its own half", () => {
    const desk = put(kept("a", "b", "c"), "c", "a", "right");
    expect(drawn(desk)).toBe("a [b] | *[c]");
    expect(drawn(openIn(desk, s("a")))).toBe("*[a] b | [c]");
    expect(drawn(openIn(desk, s("d")))).toBe("a [b] | *c [d]~");
  });

  test("a page is one tab whatever its path is", () => {
    const desk = openIn(openIn(EMPTY_DESK, { kind: "admin", path: "" }), { kind: "admin", path: "/people" });
    expect(tabsOf(desk)).toHaveLength(1);
    expect(hashOf(activeView(desk))).toBe("#/admin/people");
  });

  test("one instead of another keeps the place", () => {
    const desk = activate(kept("a", "b", "c"), "");
    expect(drawn(openIn(desk, s("d"), { kept: true, instead: idOf(desk, "a") }))).toBe("*d b [c]");
    expect(drawn(openIn(desk, s("d"), { kept: true, instead: idOf(desk, "c") }))).toBe("*a b [d]");
    expect(drawn(openIn(desk, s("b"), { instead: idOf(desk, "c") }))).toBe("*a [b]");
  });

  test("one that comes late stays behind what is on screen", () => {
    const desk = put(openIn(kept("a", "b"), s("look")), "a", "b", "left");
    expect(drawn(openIn(desk, s("d"), { kept: true, behind: true }))).toBe("*[a] d | b [look]~");
    const right = activate(desk, idOf(desk, "look"));
    expect(drawn(openIn(right, s("d"), { kept: true, behind: true }))).toBe("[a] | *b [look]~ d");
    expect(drawn(openIn(right, s("d"), { kept: true, instead: idOf(desk, "a") }))).toBe("[d] | *b [look]~");
    expect(openIn(right, s("a"), { behind: true })).toBe(right);
  });
});

describe("closing", () => {
  test("the next one takes over, then the one before", () => {
    const desk = activate(kept("a", "b", "c"), "");
    const middle = activate(desk, idOf(desk, "b"));
    expect(drawn(closeTabs(middle, [idOf(desk, "b")]))).toBe("*a [c]");
    expect(drawn(closeTabs(desk, [idOf(desk, "c")]))).toBe("*a [b]");
    expect(drawn(closeTabs(middle, [idOf(desk, "a")]))).toBe("*[b] c");
    expect(
      closeTabs(
        desk,
        tabsOf(desk).map((tab) => tab.id),
      ),
    ).toEqual(EMPTY_DESK);
  });

  test("an emptied half gives its room to the other", () => {
    const desk = put(kept("a", "b"), "b", "a", "right");
    const closed = closeTabs(desk, [idOf(desk, "b")]);
    expect(drawn(closed)).toBe("*[a]");
    expect(placeDesk(closed).splits).toHaveLength(0);
    expect(placeDesk(closed).groups[0]?.spot).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  test("nothing changes for a tab that is not there", () => {
    const desk = kept("a");
    expect(closeTabs(desk, ["nope"])).toBe(desk);
    expect(keepTab(desk, "nope")).toBe(desk);
    expect(activate(desk, "nope")).toBe(desk);
  });
});

describe("moving", () => {
  test("to every side", () => {
    const desk = kept("a", "b");
    expect(drawn(put(desk, "b", "a", "right"))).toBe("[a] | *[b]");
    expect(drawn(put(desk, "b", "a", "left"))).toBe("*[b] | [a]");
    const below = placeDesk(put(desk, "b", "a", "bottom"));
    expect(below.groups.map(({ spot }) => [spot.y, spot.h])).toEqual([
      [0, 0.5],
      [0.5, 0.5],
    ]);
    expect(drawn(put(desk, "b", "a", "top"))).toBe("*[b] | [a]");
  });

  test("within a bar and into another one", () => {
    const desk = kept("a", "b", "c");
    expect(drawn(put(desk, "a", "a", "center", 3))).toBe("*b c [a]");
    expect(drawn(put(desk, "c", "a", "center", 0))).toBe("*[c] a b");
    expect(drawn(put(desk, "b", "a", "center", 1))).toBe("*a [b] c");
    const halves = put(desk, "c", "a", "right");
    expect(drawn(put(halves, "a", "c", "center", 0))).toBe("[b] | *[a] c");
    expect(drawn(put(halves, "c", "a", "center"))).toBe("*a b [c]");
  });

  test("the chat on screen stays itself when it is moved to a side, what was behind it gets a new pane", () => {
    const desk = kept("a", "b");
    const halves = put(desk, "b", "a", "right");
    expect(groupOf(halves, "b")).toBe(groupOf(desk, "b"));
    expect(groupOf(halves, "a")).not.toBe(groupOf(desk, "a"));
    const other = put(desk, "a", "b", "right");
    expect(groupOf(other, "b")).toBe(groupOf(desk, "b"));
    expect(groupOf(other, "a")).not.toBe(groupOf(desk, "a"));
  });

  test("the only tab cannot be split from itself", () => {
    const desk = kept("a");
    expect(drawn(put(desk, "a", "a", "right"))).toBe("*[a]");
    expect(drawn(put(desk, "a", "a", "center", 1))).toBe("*[a]");
  });

  test("a session that is not open yet lands where it is dropped", () => {
    const desk = kept("a");
    expect(drawn(putTab(desk, s("x"), { group: desk.active, zone: "right" }))).toBe("[a] | *[x]");
    expect(drawn(putTab(EMPTY_DESK, s("x"), { group: "", zone: "center" }))).toBe("*[x]");
  });
});

describe("room", () => {
  test("a split keeps a tenth for each side", () => {
    const desk = put(kept("a", "b"), "b", "a", "right");
    const id = placeDesk(desk).splits[0]?.split.id ?? "";
    expect(placeDesk(resize(desk, id, 0.7)).groups[0]?.spot.w).toBe(0.7);
    expect(placeDesk(resize(desk, id, 0)).groups[0]?.spot.w).toBe(0.1);
    expect(placeDesk(resize(desk, id, 2)).groups[0]?.spot.w).toBe(0.9);
    expect(resize(desk, id, 0.5)).toBe(desk);
  });
});

describe("keeping", () => {
  const titles = (id: string): string | undefined => (id === "a" ? "Shop" : undefined);

  test("the desk comes back as it was", () => {
    const desk = activate(put(openIn(kept("a", "b"), { kind: "machines" }), "b", "a", "right"), "");
    const back = readDesk(JSON.parse(JSON.stringify(packDesk(desk, titles))));
    expect(drawn(back)).toBe(drawn(desk));
    expect(activeTab(back)?.view).toEqual(s("b"));
    expect(tabWith(back, s("a"))?.title).toBe("Shop");
    expect(tabWith(back, s("b"))?.title).toBeUndefined();
  });

  test("a new session page is not kept", () => {
    const desk = openIn(kept("a"), { kind: "new" });
    expect(drawn(readDesk(packDesk(desk, titles)))).toBe("*[a]");
    expect(readDesk(packDesk(openIn(EMPTY_DESK, { kind: "new" }), titles))).toEqual(EMPTY_DESK);
  });

  test("what was damaged is left out", () => {
    for (const bad of [
      null,
      1,
      "x",
      [],
      {},
      { tabs: [] },
      { tabs: [{ at: "javascript:1" }] },
      { dir: "row" },
    ]) {
      expect(readDesk(bad)).toEqual(EMPTY_DESK);
    }
    const half = {
      dir: "row",
      ratio: 9,
      a: { tabs: [{ at: "#/s/a", kept: true }] },
      b: { tabs: [{ at: 4 }] },
    };
    expect(drawn(readDesk(half))).toBe("*[a]");
    const twice = { tabs: [{ at: "#/s/a", kept: true }, { at: "#/s/a" }], current: "#/s/zz" };
    expect(drawn(readDesk(twice))).toBe("*[a]");
  });
});
