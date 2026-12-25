import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { defineWebModule, type WebModule } from "./module";
import { activateWebModules } from "./registry";
import { Shell } from "./shell";

const calls: string[] = [];

const alpha = defineWebModule({
  manifest: { id: "alpha", phase: 2 },
  strings: {
    en: {
      "alpha.nav": "Alpha",
      "alpha.settings": "Alpha settings",
      "alpha.panel": "Panel",
      "alpha.act": "Act",
    },
    tr: {
      "alpha.nav": "Alfa",
      "alpha.settings": "Alfa ayarları",
      "alpha.panel": "Bölme",
      "alpha.act": "Yap",
    },
  },
  setup(ctx) {
    ctx.nav.add("main", {
      labelKey: "alpha.nav",
      order: 20,
      view: () => <p data-view="alpha">alpha view</p>,
    });
    ctx.settings.add("prefs", { labelKey: "alpha.settings", view: () => <p>prefs</p> });
    ctx.session.panel("panel", { labelKey: "alpha.panel", view: ({ sessionId }) => <p>{sessionId}</p> });
    ctx.session.action("act", {
      labelKey: "alpha.act",
      run: ({ sessionId }) => {
        calls.push(`session:${sessionId}`);
      },
    });
    ctx.machine.action("act", {
      labelKey: "alpha.act",
      run: ({ machineId }) => {
        calls.push(`machine:${machineId}`);
      },
    });
    ctx.admin.section("console", { labelKey: "alpha.settings", view: () => <p>admin</p> });
    ctx.admin.action("act", { labelKey: "alpha.act", run: () => {} });
  },
});

const beta = defineWebModule({
  manifest: { id: "beta", phase: 2, dependsOn: ["alpha"] },
  strings: { en: { "beta.nav": "Beta" } },
  setup(ctx) {
    ctx.nav.add("main", { labelKey: "beta.nav", order: 10, view: () => <p data-view="beta">beta view</p> });
  },
});

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  calls.length = 0;
});

const render = (web: ReturnType<typeof activateWebModules>): HTMLElement => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(<Shell web={web} />));
  return container;
};

describe("web registry", () => {
  test("active modules contribute to every slot, ordered and namespaced", async () => {
    const web = activateWebModules([alpha, beta], ["alpha", "beta", "journal"], "en");
    expect(web.registry.modules).toEqual(["alpha", "beta"]);
    expect(web.registry.nav().map((e) => e.id)).toEqual(["beta.main", "alpha.main"]);
    expect(web.registry.settings().map((e) => e.id)).toEqual(["alpha.prefs"]);
    expect(web.registry.sessionPanels().map((e) => e.id)).toEqual(["alpha.panel"]);
    expect(web.registry.adminSections().map((e) => e.id)).toEqual(["alpha.console"]);
    expect(web.registry.adminActions().map((e) => e.id)).toEqual(["alpha.act"]);
    await web.registry.sessionActions()[0]?.run({ sessionId: "s_1" });
    await web.registry.machineActions()[0]?.run({ machineId: "m_1" });
    expect(calls).toEqual(["session:s_1", "machine:m_1"]);
  });

  test("an inactive module leaves no trace", () => {
    const web = activateWebModules([alpha, beta], [], "tr");
    expect(web.registry.modules).toEqual([]);
    for (const list of [
      web.registry.nav(),
      web.registry.settings(),
      web.registry.sessionPanels(),
      web.registry.sessionActions(),
      web.registry.machineActions(),
      web.registry.adminSections(),
      web.registry.adminActions(),
    ]) {
      expect(list).toEqual([]);
    }
    expect(web.i18n.has("alpha.nav", "en")).toBe(false);
  });

  test("a web module may depend on a module the hub runs without a web part", () => {
    const search = defineWebModule({
      manifest: { id: "search", phase: 2, dependsOn: ["journal"] },
      strings: { en: { "search.nav": "Search" } },
      setup: (ctx) => ctx.nav.add("main", { labelKey: "search.nav", view: () => null }),
    });
    const web = activateWebModules([search], ["journal", "journal", "search"], "en");
    expect(web.registry.modules).toEqual(["search"]);
    expect(web.registry.nav().map((e) => e.id)).toEqual(["search.main"]);
    expect(() => activateWebModules([search], ["search"], "en")).toThrow(
      'module "search" depends on unknown module "journal"',
    );
  });

  test("a module whose dependency is inactive is refused", () => {
    expect(() => activateWebModules([alpha, beta], ["beta"], "en")).toThrow(
      'module "beta" needs module "alpha", which is not enabled',
    );
  });

  test("labels without an English string and duplicate ids are refused", () => {
    const noLabel: WebModule = {
      manifest: { id: "gamma", phase: 2 },
      setup: (ctx) => ctx.nav.add("main", { labelKey: "gamma.nav", view: () => null }),
    };
    expect(() => activateWebModules([noLabel], ["gamma"], "en")).toThrow(
      'label "gamma.nav" has no English string',
    );
    const twice: WebModule = {
      manifest: { id: "delta", phase: 2 },
      strings: { en: { "delta.nav": "D" } },
      setup: (ctx) => {
        ctx.nav.add("main", { labelKey: "delta.nav", view: () => null });
        ctx.nav.add("main", { labelKey: "delta.nav", view: () => null });
      },
    };
    expect(() => activateWebModules([twice], ["delta"], "en")).toThrow(
      'navigation entry "delta.main" is already registered',
    );
    const foreign: WebModule = { manifest: { id: "eps", phase: 2 }, strings: { en: { "alpha.nav": "x" } } };
    expect(() => activateWebModules([foreign], ["eps"], "en")).toThrow('may only add strings named "eps.*"');
  });
});

describe("Shell", () => {
  test("renders the nav in the chosen language and switches views", () => {
    const container = render(activateWebModules([alpha, beta], ["alpha", "beta"], "tr"));
    const buttons = [...container.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons).toEqual(["Beta", "Alfa"]);
    expect(container.querySelector("nav")?.getAttribute("aria-label")).toBe("Ana menü");
    expect(container.querySelector("[data-view]")?.getAttribute("data-view")).toBe("beta");
    act(() => (container.querySelector('[data-entry="alpha.main"]') as HTMLButtonElement).click());
    expect(container.querySelector("[data-view]")?.getAttribute("data-view")).toBe("alpha");
    expect(container.querySelector('[aria-current="page"]')?.textContent).toBe("Alfa");
  });

  test("shows the empty text when no module adds a view", () => {
    const container = render(activateWebModules([alpha], [], "tr"));
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.querySelector("main")?.textContent).toBe("Burada henüz bir şey yok.");
  });
});
