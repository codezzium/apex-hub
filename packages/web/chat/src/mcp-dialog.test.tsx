import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { HubError, type McpList, type McpServer, type McpState } from "@apex-hub/protocol";
import { createI18n, LOCALES, type Locale, problemCatalog } from "@apex-hub/web-kit";
import { settleKit } from "@apex-hub/web-kit/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { McpDialog, type McpPort } from "./mcp-dialog";
import { MCP_STRINGS } from "./mcp-strings";

let root: Root | null = null;
let closed = 0;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  closed = 0;
  document.body.innerHTML = "";
});

function words(locale: Locale) {
  const value = createI18n(locale);
  for (const l of LOCALES) {
    value.add("chat", l, MCP_STRINGS[l]);
    value.add(
      "problem",
      l,
      problemCatalog({
        claude_said_no: ["Claude bunu yapamadı: {detail}"],
        claude_no_answer: ["Claude zamanında cevap vermedi.", "Biraz sonra yeniden dene."],
        address_wrong: ["Bu, girişin sonundaki sayfanın adresi değil."],
      }),
    );
  }
  return value;
}

const tr = words("tr");
const BROKEN_ERROR = 'Executable not found in $PATH: "no-such-command"';
const URL_OF_PAGE = "https://auth.example.com:8443/authorize?state=s";
const PASTED = "http://localhost:41999/callback?code=c&state=s";

const server = (name: string, state: McpState, more: Partial<McpServer> = {}): McpServer => ({
  name,
  state,
  scope: "project",
  tools: state === "connected" ? 4 : null,
  error: null,
  ...more,
});
const three = [
  server("broken", "failed", { error: BROKEN_ERROR }),
  server("tracker", "needs-auth"),
  server("docs", "connected"),
];
const listOf = (...servers: McpServer[]): McpList => ({ servers });
const withState = (name: string, state: McpState, more: Partial<McpServer> = {}): McpList =>
  listOf(...three.map((entry) => (entry.name === name ? server(name, state, more) : entry)));
const saidNo = (detail: string) =>
  new HubError("conflict", "english", false, { problem: "claude_said_no", params: { detail } });

type Answer = McpList | Error | Promise<McpList>;

function fakePort(answers: Partial<Record<keyof McpPort, readonly (Answer | string)[]>> = {}) {
  const calls: string[] = [];
  const left = new Map(Object.entries(answers).map(([name, list]) => [name, [...list]]));
  const next = async (name: string, call: string): Promise<McpList | string> => {
    calls.push(call);
    const answer = await (left.get(name)?.shift() ?? listOf(...three));
    if (answer instanceof Error) {
      throw answer;
    }
    return answer;
  };
  const list = async (name: string, call: string): Promise<McpList> => {
    const answer = await next(name, call);
    return typeof answer === "string" ? listOf() : answer;
  };
  const port: McpPort = {
    list: () => list("list", "list"),
    reconnect: (name) => list("reconnect", `reconnect ${name}`),
    toggle: (name, on) => list("toggle", `toggle ${name} ${on ? "on" : "off"}`),
    signIn: async (name) => {
      const answer = await next("signIn", `signIn ${name}`);
      return { url: typeof answer === "string" ? answer : URL_OF_PAGE, paste: true };
    },
    signInDone: (name, address) => list("signInDone", `signInDone ${name} ${address}`),
  };
  return { port, calls };
}

const dialog = (): HTMLElement | null => document.body.querySelector<HTMLElement>('[role="dialog"]');
async function open(port: McpPort, i18n = tr): Promise<void> {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await settleKit(() => {
    root?.render(
      <McpDialog
        i18n={i18n}
        port={port}
        onClose={() => {
          closed += 1;
        }}
      />,
    );
  });
  for (
    let tries = 0;
    tries < 30 && dialog() !== null && document.activeElement === document.body;
    tries += 1
  ) {
    await settleKit();
  }
}

const rows = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>(".mcp-row")];
const nameOf = (row: Element): string => row.querySelector(".mcp-name")?.textContent ?? "";
const rowOf = (name: string): HTMLElement => {
  const row = rows().find((entry) => nameOf(entry) === name);
  if (row === undefined) {
    throw new Error(`no row for ${name}`);
  }
  return row;
};
const stateOf = (name: string): string => rowOf(name).querySelector('[role="status"]')?.textContent ?? "";
const switchOf = (name: string): HTMLElement | null =>
  rowOf(name).querySelector<HTMLElement>('[role="switch"]');
const isOn = (name: string): boolean => switchOf(name)?.getAttribute("aria-checked") === "true";
const buttonOf = (name: string, label: string): HTMLButtonElement | undefined =>
  [...rowOf(name).querySelectorAll("button")].find((button) => button.textContent === label);
const alertOf = (name: string): string | undefined =>
  rowOf(name).querySelector('[role="alert"]')?.textContent ?? undefined;
const labels = (row: Element): string[] =>
  [...row.querySelectorAll("button")].map((button) => button.textContent ?? "");
const textOfIds = (element: Element | null | undefined, attribute: string): string =>
  (element?.getAttribute(attribute) ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");

function focused(): string {
  const at = document.activeElement;
  const row = at?.closest(".mcp-row") ?? null;
  const what = at === row ? "row" : (at?.getAttribute("role") ?? at?.tagName.toLowerCase());
  return `${row === null ? "" : `${nameOf(row)}: `}${what}${what === "button" || what === "a" ? ` ${at?.textContent}` : ""}`;
}

const press = (target: HTMLElement | null | undefined): Promise<void> =>
  settleKit(() => {
    if (target == null) {
      throw new Error("nothing to press");
    }
    target.focus();
    target.click();
  });

async function paste(name: string, text: string): Promise<HTMLInputElement> {
  const input = rowOf(name).querySelector<HTMLInputElement>(".mcp-signin .input");
  if (input === null) {
    throw new Error("no field");
  }
  await settleKit(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}

const submit = (name: string): Promise<void> =>
  settleKit(() => rowOf(name).querySelector<HTMLFormElement>("form")?.requestSubmit());

describe("the MCP servers of a session", () => {
  test("every server has its name, one word, its error or tools, and only the action it needs", async () => {
    const { port, calls } = fakePort();
    await open(port);
    expect(dialog()?.querySelector("h2")?.textContent).toBe("MCP sunucuları");
    expect(rows().map((row) => [nameOf(row), stateOf(nameOf(row)), labels(row), isOn(nameOf(row))])).toEqual([
      ["broken", "bağlanamadı", ["Yeniden bağlan"], true],
      ["tracker", "giriş gerekiyor", ["Giriş yap"], true],
      ["docs", "bağlı · 4 araç", [], true],
    ]);
    expect(rowOf("broken").querySelector(".mcp-error")?.textContent).toBe(BROKEN_ERROR);
    expect(document.body.querySelectorAll(".mcp-error")).toHaveLength(1);
    expect(textOfIds(switchOf("docs"), "aria-labelledby")).toBe("docs");
    expect(textOfIds(rowOf("docs"), "aria-labelledby")).toBe("docs");
    expect(textOfIds(buttonOf("broken", "Yeniden bağlan"), "aria-describedby")).toBe("broken");
    expect(focused()).toBe("broken: button Yeniden bağlan");
    expect(calls).toEqual(["list"]);
    await settleKit(() => dialog()?.querySelector<HTMLElement>('[aria-label="Kapat"]')?.click());
    expect(closed).toBe(1);
  });

  test("the words exist in both languages, and one tool is not many", async () => {
    expect(Object.keys(MCP_STRINGS.tr).sort()).toEqual(Object.keys(MCP_STRINGS.en).sort());
    const { port } = fakePort({
      list: [
        listOf(
          server("one", "connected", { tools: 1 }),
          server("quiet", "connected", { tools: null }),
          server("off", "disabled"),
        ),
      ],
    });
    await open(port, words("en"));
    expect([stateOf("one"), stateOf("quiet"), stateOf("off"), isOn("off")]).toEqual([
      "connected · 1 tool",
      "connected",
      "off",
      false,
    ]);
  });

  test("without a server there is one sentence", async () => {
    await open(fakePort({ list: [listOf()] }).port);
    expect(dialog()?.querySelector(".dialog-body")?.textContent).toBe("Bu oturumda MCP sunucusu yok.");
  });

  test("nothing opens until the answer is there, and only a slow one is waited for in words", async () => {
    const answer = Promise.withResolvers<McpList>();
    await open(fakePort({ list: [answer.promise] }).port);
    expect(dialog()).toBeNull();
    await act(async () => Bun.sleep(620));
    expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe("Claude'a soruluyor…");
    await settleKit(() => answer.resolve(listOf(...three)));
    expect(rows()).toHaveLength(0);
    await act(async () => Bun.sleep(520));
    expect(rows()).toHaveLength(3);
    expect(dialog()?.textContent).not.toContain("Claude'a soruluyor…");
  });

  test("a list that cannot be read says why and is asked for again", async () => {
    const { port, calls } = fakePort({
      list: [new HubError("delivery_failed", "english", true, { problem: "claude_no_answer" })],
    });
    await open(port);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
      "Claude zamanında cevap vermedi.Biraz sonra yeniden dene.Tekrar dene",
    );
    await press(dialog()?.querySelector<HTMLElement>('[role="alert"] button'));
    expect(calls).toEqual(["list", "list"]);
    expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
    expect(rows()).toHaveLength(3);
  });

  test("a server that connects keeps its place and hands the focus to its row", async () => {
    const connected = [three[2], server("broken", "connected", { tools: 2 }), three[1]].flatMap(
      (entry) => entry ?? [],
    );
    const { port, calls } = fakePort({ reconnect: [listOf(...connected, server("new", "connected"))] });
    await open(port);
    await press(buttonOf("broken", "Yeniden bağlan"));
    expect(calls).toEqual(["list", "reconnect broken"]);
    expect(rows().map(nameOf)).toEqual(["broken", "tracker", "docs", "new"]);
    expect(stateOf("broken")).toBe("bağlı · 2 araç");
    expect(labels(rowOf("broken"))).toEqual([]);
    expect(rowOf("broken").querySelector(".mcp-error")).toBeNull();
    expect(focused()).toBe("broken: row");
  });

  test("a server that still fails says so each time, until its state changes", async () => {
    const { port } = fakePort({ toggle: [withState("broken", "connected")] });
    await open(port);
    await press(buttonOf("broken", "Yeniden bağlan"));
    expect(alertOf("broken")).toBe("Bu işe yaramadı.");
    expect(rowOf("broken").querySelector(".mcp-error")?.textContent).toBe(BROKEN_ERROR);
    expect(focused()).toBe("broken: button Yeniden bağlan");
    expect([alertOf("tracker"), alertOf("docs")]).toEqual([undefined, undefined]);
    await press(switchOf("docs"));
    expect([stateOf("broken"), alertOf("broken")]).toEqual(["bağlı · 4 araç", undefined]);
  });

  test("a switch moves at once, only its row is held, and the others go on", async () => {
    const off = Promise.withResolvers<McpList>();
    const { port, calls } = fakePort({
      toggle: [off.promise, withState("tracker", "disabled")],
      reconnect: [withState("broken", "connected")],
    });
    await open(port);
    await press(switchOf("docs"));
    expect([isOn("docs"), stateOf("docs"), rowOf("docs").getAttribute("aria-busy")]).toEqual([
      false,
      "bağlı · 4 araç",
      "true",
    ]);
    expect(switchOf("docs")?.getAttribute("aria-readonly")).toBe("true");
    await press(switchOf("docs"));
    expect(calls).toEqual(["list", "toggle docs off"]);
    expect([
      rowOf("broken").getAttribute("aria-busy"),
      switchOf("broken")?.getAttribute("aria-readonly"),
    ]).toEqual([null, null]);
    await press(buttonOf("broken", "Yeniden bağlan"));
    expect([stateOf("broken"), isOn("docs")]).toEqual(["bağlı · 4 araç", false]);
    await settleKit(() => off.resolve(withState("docs", "disabled")));
    expect([isOn("docs"), stateOf("docs"), rowOf("docs").getAttribute("aria-busy")]).toEqual([
      false,
      "kapalı",
      null,
    ]);
    expect(focused()).toBe("broken: row");
  });

  test("a held button keeps the focus and takes no second press", async () => {
    const answer = Promise.withResolvers<McpList>();
    const { port, calls } = fakePort({ reconnect: [answer.promise], toggle: [answer.promise] });
    await open(port);
    const button = buttonOf("broken", "Yeniden bağlan");
    await press(button);
    await press(button);
    await press(switchOf("broken"));
    expect(calls).toEqual(["list", "reconnect broken"]);
    expect([button?.getAttribute("aria-disabled"), button?.disabled, isOn("broken")]).toEqual([
      "true",
      false,
      true,
    ]);
    expect(buttonOf("tracker", "Giriş yap")?.hasAttribute("aria-disabled")).toBe(false);
    await press(switchOf("tracker"));
    await act(async () => Bun.sleep(620));
    expect([stateOf("broken"), labels(rowOf("broken"))]).toEqual(["bağlanıyor", ["Yeniden bağlan"]]);
    expect(document.body.querySelectorAll(".spin")).toHaveLength(1);
    expect(button?.querySelector(".spin")).not.toBeNull();
    await settleKit(() => answer.resolve(withState("broken", "connected")));
    await act(async () => Bun.sleep(520));
    expect(stateOf("broken")).toBe("bağlı · 4 araç");
  });

  test("a refusal of claude is told, and the row shows what claude says now", async () => {
    const { port, calls } = fakePort({
      list: [withState("broken", "disabled"), listOf(...three)],
      toggle: [saidNo(BROKEN_ERROR), saidNo("not allowed")],
    });
    await open(port);
    await press(switchOf("broken"));
    expect(calls).toEqual(["list", "toggle broken on", "list"]);
    expect([isOn("broken"), stateOf("broken"), alertOf("broken")]).toEqual([true, "bağlanamadı", undefined]);
    await press(switchOf("docs"));
    expect([isOn("docs"), alertOf("docs")]).toEqual([true, "Claude bunu yapamadı: not allowed"]);
  });

  test("a switch that does not move in claude goes back and says so", async () => {
    const { port } = fakePort({
      list: [withState("docs", "disabled")],
      toggle: [withState("docs", "disabled"), listOf(...three), listOf(...three)],
    });
    await open(port);
    await press(switchOf("docs"));
    expect([isOn("docs"), alertOf("docs")]).toEqual([false, "Bu işe yaramadı."]);
    await press(switchOf("docs"));
    expect([isOn("docs"), alertOf("docs")]).toEqual([true, undefined]);
    await press(switchOf("docs"));
    expect([isOn("docs"), alertOf("docs")]).toEqual([true, "Bu işe yaramadı."]);
  });

  test("a switch goes back when nobody answers, and says why", async () => {
    const { port, calls } = fakePort({
      toggle: [new HubError("delivery_failed", "english", true, { problem: "claude_no_answer" })],
    });
    await open(port);
    await press(switchOf("docs"));
    expect(calls).toEqual(["list", "toggle docs off"]);
    expect([isOn("docs"), rowOf("docs").getAttribute("aria-busy")]).toEqual([true, null]);
    expect(alertOf("docs")).toBe("Claude zamanında cevap vermedi.Biraz sonra yeniden dene.");
  });

  test("a server that is still connecting is looked at again until it is done", async () => {
    const { port, calls } = fakePort({
      list: [withState("docs", "pending"), listOf(...three), withState("docs", "failed")],
    });
    await open(port);
    expect([stateOf("docs"), isOn("docs")]).toEqual(["bağlanıyor", true]);
    await act(async () => Bun.sleep(550));
    expect([stateOf("docs"), calls.length]).toEqual(["bağlı · 4 araç", 2]);
    await act(async () => Bun.sleep(1100));
    expect([stateOf("docs"), calls.length]).toEqual(["bağlı · 4 araç", 2]);
  });
});

describe("signing in at a server", () => {
  test("a real link leads there, and the address of the last page ends the sign-in", async () => {
    const openWindow = spyOn(window, "open");
    const done = Promise.withResolvers<McpList>();
    const { port, calls } = fakePort({ signInDone: [done.promise] });
    await open(port);
    await press(buttonOf("tracker", "Giriş yap"));
    const link = rowOf("tracker").querySelector("a");
    expect([link?.href, link?.target, link?.rel, link?.textContent]).toEqual([
      URL_OF_PAGE,
      "_blank",
      "noopener noreferrer",
      "Giriş sayfasını aç",
    ]);
    expect(rowOf("tracker").querySelector(".mcp-host")?.textContent).toBe("auth.example.com:8443");
    expect(textOfIds(link, "aria-describedby")).toBe("auth.example.com:8443");
    expect(focused()).toBe("tracker: a Giriş sayfasını aç");
    expect(document.body.querySelectorAll(".mcp-signin")).toHaveLength(1);
    expect(labels(rowOf("tracker"))).toEqual(["Vazgeç", "Girişi tamamla"]);
    expect(buttonOf("tracker", "Girişi tamamla")?.disabled).toBe(true);
    await submit("tracker");
    expect(calls).toEqual(["list", "signIn tracker"]);
    const input = await paste("tracker", `  ${PASTED}\n`);
    expect(input.getAttribute("aria-label")).toBe("O sayfanın adresi");
    expect(textOfIds(input, "aria-describedby")).toContain("(http://localhost ile başlar)");
    await submit("tracker");
    await submit("tracker");
    await press(buttonOf("tracker", "Vazgeç"));
    expect(calls.slice(2)).toEqual([`signInDone tracker ${PASTED}`]);
    expect([input.isConnected, input.readOnly]).toEqual([true, true]);
    await settleKit(() => done.resolve(withState("tracker", "connected", { tools: 2 })));
    expect([stateOf("tracker"), labels(rowOf("tracker"))]).toEqual(["bağlı · 2 araç", []]);
    expect(rowOf("tracker").querySelector(".mcp-signin")).toBeNull();
    expect(focused()).toBe("tracker: row");
    expect(openWindow).not.toHaveBeenCalled();
    openWindow.mockRestore();
  });

  test("a sign-in that ends somewhere else asks for no address, only to connect again", async () => {
    const { port, calls } = fakePort({ reconnect: [withState("tracker", "connected", { tools: 2 })] });
    await open({ ...port, signIn: async () => ({ url: URL_OF_PAGE, paste: false }) });
    await press(buttonOf("tracker", "Giriş yap"));
    expect(rowOf("tracker").querySelector("a")?.href).toBe(URL_OF_PAGE);
    expect(rowOf("tracker").querySelector(".input")).toBeNull();
    expect(labels(rowOf("tracker"))).toEqual(["Vazgeç", "Yeniden bağlan"]);
    await press(buttonOf("tracker", "Yeniden bağlan"));
    expect(calls).toEqual(["list", "reconnect tracker"]);
    expect([stateOf("tracker"), rowOf("tracker").querySelector(".mcp-signin")]).toEqual([
      "bağlı · 2 araç",
      null,
    ]);
  });

  test("an address that is not a web address is never a link", async () => {
    const bad = ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "auth.example.com", ""];
    const { port } = fakePort({ signIn: bad });
    await open(port);
    for (const _ of bad) {
      await press(buttonOf("tracker", "Giriş yap"));
      expect(document.body.querySelector("a")).toBeNull();
      expect(alertOf("tracker")).toBe("Claude giriş için bir web adresi vermedi.");
    }
  });

  test("a wrong address stays in the field, and cancel gives the button back", async () => {
    const { port, calls } = fakePort({
      signInDone: [new HubError("invalid", "english", false, { problem: "address_wrong" })],
    });
    await open(port);
    await press(buttonOf("tracker", "Giriş yap"));
    const input = await paste("tracker", "https://example.com");
    await submit("tracker");
    expect(alertOf("tracker")).toBe("Bu, girişin sonundaki sayfanın adresi değil.");
    expect([input.isConnected, input.value, focused()]).toEqual([
      true,
      "https://example.com",
      "tracker: input",
    ]);
    await press(buttonOf("tracker", "Vazgeç"));
    expect(rowOf("tracker").querySelector(".mcp-signin")).toBeNull();
    expect(alertOf("tracker")).toBeUndefined();
    expect(focused()).toBe("tracker: button Giriş yap");
    await press(buttonOf("tracker", "Giriş yap"));
    expect(rowOf("tracker").querySelector<HTMLInputElement>(".input")?.value).toBe("");
    expect(calls.filter((call) => call === "signIn tracker")).toHaveLength(2);
  });

  test("when claude refuses the address or still wants a sign-in, it starts anew", async () => {
    const { port } = fakePort({ signInDone: [saidNo("the code is too old"), listOf(...three)] });
    await open(port);
    for (const told of ["Claude bunu yapamadı: the code is too old", "Bu işe yaramadı."]) {
      await press(buttonOf("tracker", "Giriş yap"));
      expect(alertOf("tracker")).toBeUndefined();
      await paste("tracker", PASTED);
      await submit("tracker");
      expect([alertOf("tracker"), labels(rowOf("tracker"))]).toEqual([told, ["Giriş yap"]]);
      expect(focused()).toBe("tracker: row");
    }
  });

  test("a sign-in that is open ends when the server is switched off, and does not steal the focus", async () => {
    const page = Promise.withResolvers<string>();
    const { port } = fakePort({ toggle: [withState("tracker", "disabled"), listOf(...three)] });
    await open({ ...port, signIn: async () => ({ url: await page.promise, paste: true }) });
    await press(buttonOf("tracker", "Giriş yap"));
    await settleKit(() => switchOf("docs")?.focus());
    await settleKit(() => page.resolve(URL_OF_PAGE));
    expect(rowOf("tracker").querySelector("a")).not.toBeNull();
    expect(focused()).toBe("docs: switch");
    await press(switchOf("tracker"));
    expect([stateOf("tracker"), rowOf("tracker").querySelector(".mcp-signin")]).toEqual(["kapalı", null]);
    expect(focused()).toBe("tracker: switch");
    await press(switchOf("tracker"));
    expect([stateOf("tracker"), rowOf("tracker").querySelector(".mcp-signin")]).toEqual([
      "giriş gerekiyor",
      null,
    ]);
  });
});
