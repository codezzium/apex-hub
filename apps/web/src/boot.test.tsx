import { afterEach, describe, expect, test } from "bun:test";
import { fixtureWebModule } from "@apex-hub/tool-fixture-module/web";
import { Shell } from "@apex-hub/web-shell";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { bootWeb, loadActiveModules } from "./boot";
import { webModules } from "./modules";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const render = (web: ReturnType<typeof bootWeb>): HTMLElement => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(<Shell web={web} />));
  return container;
};

const reply = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("loadActiveModules", () => {
  test("returns the hub's module ids", async () => {
    expect(await loadActiveModules(reply(200, { modules: ["identity", "fixture"] }))).toEqual([
      "identity",
      "fixture",
    ]);
  });

  test("refuses errors and unknown shapes", async () => {
    await expect(loadActiveModules(reply(503, {}))).rejects.toThrow("answered 503");
    for (const body of [null, [], { modules: "x" }, { modules: [1] }, {}]) {
      await expect(loadActiveModules(reply(200, body))).rejects.toThrow("unknown shape");
    }
  });
});

describe("web app with the fixture module", () => {
  test("switched on, its nav entry shows in Turkish and opens its view", () => {
    const web = bootWeb([...webModules, fixtureWebModule], ["identity", "journal", "fixture"], ["tr-TR"]);
    expect(web.registry.modules).toEqual(["fixture"]);
    expect(web.registry.sessionPanels().map((p) => p.id)).toEqual(["fixture.panel"]);
    expect(web.registry.machineActions().map((a) => a.id)).toEqual(["fixture.action"]);
    expect(web.registry.adminSections().map((a) => a.id)).toEqual(["fixture.section"]);
    expect(web.i18n.missing("tr")).toEqual([]);
    const container = render(web);
    expect([...container.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Deneme"]);
    expect(container.querySelector('[data-view="fixture"]')).not.toBeNull();
  });

  test("switched off, nothing of it appears", () => {
    const web = bootWeb([...webModules, fixtureWebModule], ["identity", "journal"], ["en-US"]);
    expect(web.registry.modules).toEqual([]);
    expect(web.registry.adminActions()).toEqual([]);
    const container = render(web);
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.textContent).toContain("Nothing here yet.");
  });

  test("its dependency on the hub's journal module must be met by the hub", () => {
    expect(() => bootWeb([...webModules, fixtureWebModule], ["identity", "fixture"], ["tr"])).toThrow(
      'module "fixture" depends on unknown module "journal"',
    );
  });

  test("the production module list ships complete Turkish strings", () => {
    const web = bootWeb(
      webModules,
      webModules.map((m) => m.manifest.id),
      ["tr"],
    );
    expect(web.i18n.missing("tr")).toEqual([]);
  });
});
