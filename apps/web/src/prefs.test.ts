import { describe, expect, test } from "bun:test";
import { DEFAULT_VIEW, type ListView, NO_ORDER } from "@apex-hub/web-sidebar";
import { browserPrefs, memoryPrefs } from "./prefs";

const folds = (closed: readonly string[] = [], opened: readonly string[] = []) => ({
  closed: new Set(closed),
  opened: new Set(opened),
});

describe("layout prefs", () => {
  test("the changed files beside the chat are closed until they are opened", () => {
    const prefs = memoryPrefs();
    expect(prefs.changes()).toBe(false);
    prefs.setChanges(true);
    expect(prefs.changes()).toBe(true);
    prefs.setChanges(false);
    expect(prefs.changes()).toBe(false);
    expect(browserPrefs({ getItem: () => "maybe", setItem: () => undefined }).changes()).toBe(false);
  });

  test("keep the side bar, the folders, the view of the list and the order by hand", () => {
    const prefs = memoryPrefs();
    expect([prefs.sidebar(), prefs.folds(), prefs.view(), prefs.order()]).toEqual([
      null,
      folds(),
      DEFAULT_VIEW,
      NO_ORDER,
    ]);
    const view: ListView = { ...DEFAULT_VIEW, layout: "status", show: "all", unread: true, machine: "build" };
    const order = { groups: ["dev\u0000/home"], rows: { "dev\u0000/home": ["b", "a"] } };
    prefs.setSidebar(false);
    prefs.setFolds(folds(["dev\u0000/home"], ["build\u0000/srv"]));
    prefs.setView(view);
    prefs.setOrder(order);
    expect([prefs.sidebar(), prefs.folds(), prefs.view(), prefs.order()]).toEqual([
      false,
      folds(["dev\u0000/home"], ["build\u0000/srv"]),
      view,
      order,
    ]);
  });

  test("ignore junk and a broken storage", () => {
    for (const junk of ["maybe", '{"x":1}', "[1,2]", '{"groups":3,"rows":[["a"]]}']) {
      const prefs = browserPrefs({ getItem: () => junk, setItem: () => undefined });
      expect([prefs.sidebar(), prefs.folds(), prefs.view(), prefs.order().groups]).toEqual([
        null,
        folds(),
        DEFAULT_VIEW,
        [],
      ]);
    }
    const broken = browserPrefs({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    });
    expect(() => broken.setView(DEFAULT_VIEW)).not.toThrow();
    expect([broken.sidebar(), broken.folds(), broken.view(), broken.order()]).toEqual([
      null,
      folds(),
      DEFAULT_VIEW,
      NO_ORDER,
    ]);
  });
});
