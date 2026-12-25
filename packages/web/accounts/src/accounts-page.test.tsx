import { afterEach, describe, expect, test } from "bun:test";
import {
  type Account,
  type AccountList,
  type AccountLogin,
  type AccountUsage,
  HubError,
} from "@apex-hub/protocol";
import { createI18n, LOCALES, problemCatalog } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AccountsPage } from "./accounts-page";
import { ACCOUNTS_PAGE_STRINGS } from "./page-strings";
import type { AccountsPort } from "./port";
import { ACCOUNTS_STRINGS } from "./strings";
import { DAY_MS } from "./view";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("accounts", l, ACCOUNTS_STRINGS[l]);
    value.add("accounts", l, ACCOUNTS_PAGE_STRINGS[l]);
    value.add(
      "problem",
      l,
      problemCatalog({
        login_code_refused: ["Claude bu kodu kabul etmedi.", "Yeni bağlantıyı aç."],
        login_no_claude: ["{machine} makinesinde Claude Code kurulu değil.", "Oraya kur."],
        login_half_code: ["Bu, kodun tamamı değil.", "Ortadaki # dahil hepsini kopyala."],
        login_gone: ["Bu giriş sona erdi.", "Yeniden başlat."],
        not_a_token: ["Bu bir Claude giriş jetonu değil."],
        measure_failed: ["Claude ölçüme cevap vermedi: {detail}"],
      }),
    );
  }
  return value;
})();

const NOW = new Date(2026, 11, 13, 12, 0).getTime();
const HOUR = 3_600_000;

const usage = (
  window: string,
  utilization: number | null,
  resetsAt: number | null,
  overrides: Partial<AccountUsage> = {},
): AccountUsage => ({
  window,
  utilization,
  resetsAt,
  status: "allowed",
  observedAt: NOW - 5 * 60_000,
  ...overrides,
});

const account = (id: string, overrides: Partial<Account> = {}): Account => ({
  id,
  label: `Hesap ${id}`,
  email: `${id}@example.test`,
  plan: "max",
  position: 0,
  limitedUntil: null,
  limitedWindow: null,
  createdAt: NOW - 10 * DAY_MS,
  copies: [{ grantId: "g1", machineName: "dev-box", osUser: "dev", state: "written" }],
  usage: [],
  measuredAt: null,
  measureError: null,
  ...overrides,
});

const listOf = (accounts: Account[], probeEveryMs: number | null = 600_000): AccountList => ({
  accounts,
  soleGrants: [],
  probeEveryMs,
});

const grants = [
  { id: "g1", spaceId: "sp1", machineName: "dev-box", osUser: "dev" },
  { id: "g2", spaceId: "sp1", machineName: "build", osUser: "ci" },
];

function fakePort() {
  const calls: string[] = [];
  let running = 0;
  let login: AccountLogin = { id: "l1", state: "starting", url: null, error: null, accountId: null };
  const port: AccountsPort & {
    setLogin(next: Partial<AccountLogin>): void;
    setRunning(next: number): void;
  } = {
    setRunning: (next: number) => {
      running = next;
    },
    setLogin: (next: Partial<AccountLogin>) => {
      login = { ...login, ...next };
    },
    addToken: async (token: string, input: unknown) => {
      calls.push(`add ${token} ${JSON.stringify(input)}`);
      return { id: "new" };
    },
    loginStart: async (grantId: string, input: unknown) => {
      calls.push(`start ${grantId} ${JSON.stringify(input)}`);
      return login;
    },
    loginState: async () => login,
    loginCode: async (loginId: string, code: string) => {
      calls.push(`code ${loginId} ${code}`);
      login = { ...login, state: "code_sent" };
      return login;
    },
    loginCancel: async (loginId: string) => {
      calls.push(`cancel ${loginId}`);
      login = { ...login, state: "cancelled" };
      return login;
    },
    removeAccount: async (accountId: string) => {
      calls.push(`remove ${accountId}`);
      return { leftovers: ["build"], running };
    },
    reorderAccounts: async (ids: readonly string[]) => {
      calls.push(`order ${ids.join(",")}`);
    },
    setCopies: async (accountId: string, grantIds: readonly string[]) => {
      calls.push(`copies ${accountId} ${grantIds.join(",")}`);
    },
  };
  return { port, calls };
}

const page = (
  list: AccountList | null,
  port: AccountsPort,
  machines = grants,
  preselected?: ReadonlySet<string>,
) => (
  <AccountsPage
    i18n={i18n}
    list={list}
    grants={machines}
    now={NOW}
    port={port}
    onFailed={() => undefined}
    onToggleSidebar={() => undefined}
    pollMs={5}
    {...(preselected === undefined ? {} : { preselected })}
  />
);

async function render(
  list: AccountList | null,
  port: AccountsPort,
  machines = grants,
  preselected?: ReadonlySet<string>,
) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(page(list, port, machines, preselected)));
  return container;
}

const click = async (element: Element | null | undefined) => {
  await act(async () => {
    if (element instanceof HTMLElement) {
      element.click();
    }
  });
};

const type = async (element: Element | null, value: string) => {
  await act(async () => {
    if (element instanceof HTMLInputElement) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
};

const button = (container: ParentNode, text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === text);

const rows = (container: ParentNode) => [
  ...container.querySelectorAll<HTMLTableRowElement>("tbody tr[data-account]"),
];

const cell = (row: Element | undefined, index: number) => row?.querySelectorAll("td")[index];

const text = (element: Element | null | undefined) => element?.textContent ?? "";

describe("accounts page", () => {
  test("each account is a row with its queue place, usage meters, last measurement, machines and token life", async () => {
    const { port } = fakePort();
    const list = listOf([
      account("a", {
        label: "İş Hesabı",
        usage: [
          usage("five_hour", 0.42, NOW + 2 * HOUR),
          usage("seven_day", 0.8, NOW + 3 * DAY_MS),
          usage("seven_day_opus", 0.95, NOW + 3 * DAY_MS),
        ],
        measuredAt: NOW - 5 * 60_000,
        copies: [
          { grantId: "g1", machineName: "dev-box", osUser: "dev", state: "written" },
          { grantId: "g2", machineName: "build", osUser: "ci", state: "missing" },
        ],
      }),
      account("b", {
        email: null,
        plan: null,
        limitedUntil: NOW + HOUR,
        createdAt: NOW - 340 * DAY_MS,
        usage: [usage("five_hour", 1, NOW + HOUR, { status: "rejected", observedAt: NOW - 3 * HOUR })],
        measuredAt: NOW - 3 * HOUR,
        measureError: {
          at: NOW - 60_000,
          message: "usage probe timed out",
          reason: { problem: "measure_failed", params: { detail: "usage probe timed out" } },
        },
      }),
      account("c", { createdAt: NOW - 400 * DAY_MS }),
    ]);
    const container = await render(list, port);
    const [a, b, c] = rows(container);
    expect(rows(container).map((row) => text(row.querySelector(".acc-name")))).toEqual([
      "İş Hesabı",
      "Hesap b",
      "Hesap c",
    ]);
    expect(rows(container).map((row) => text(row.querySelector(".acc-pos")))).toEqual(["1", "2", "3"]);
    expect(a?.querySelector<HTMLButtonElement>('[data-tip="Yukarı al"]')?.disabled).toBe(true);
    expect(c?.querySelector<HTMLButtonElement>('[data-tip="Aşağı al"]')?.disabled).toBe(true);
    expect(text(a?.querySelector(".acc-avatar"))).toBe("İH");
    expect(text(a?.querySelector(".acc-hint"))).toBe("a@example.test · Max");
    expect(b?.querySelector(".acc-hint")).toBeNull();

    const five = cell(a, 1);
    expect(five?.querySelector(".acc-meter")?.getAttribute("data-level")).toBe("ok");
    expect(text(five?.querySelector(".acc-pct"))).toBe("%42");
    expect(five?.querySelector<HTMLElement>(".acc-fill")?.style.width).toBe("42%");
    expect(five?.querySelector(".acc-track")?.getAttribute("aria-label")).toBe("5 saat kullanımı");
    expect(text(five?.querySelector(".acc-sub"))).toBe("2 sa sonra sıfırlanır");
    const seven = cell(a, 2);
    expect(seven?.querySelector(".acc-meter")?.getAttribute("data-level")).toBe("warn");
    expect([...(seven?.querySelectorAll(".acc-sub") ?? [])].map(text)).toEqual([
      "3 gün sonra sıfırlanır",
      "7 gün · Opus: %95",
    ]);
    expect(text(cell(a, 3))).toBe("5 dk önce");
    expect([...(cell(a, 4)?.querySelectorAll(".acc-chip") ?? [])].map(text)).toEqual([
      "dev-box",
      "buildjeton yok",
    ]);
    expect(cell(a, 4)?.querySelector('.acc-chip[data-state="missing"]')).not.toBeNull();
    const life = cell(a, 5)?.querySelector(".acc-badge");
    expect([text(life), life?.getAttribute("data-tone") ?? null]).toEqual(["355 gün kaldı", null]);

    expect(text(b?.querySelector(".acc-limit"))).toStartWith("limit dolu · açılış ");
    expect(cell(b, 1)?.querySelector(".acc-meter")?.getAttribute("data-level")).toBe("bad");
    expect(text(cell(b, 1)?.querySelector(".acc-pct"))).toBe("%100");
    expect(text(cell(b, 2))).toBe("—");
    expect(text(cell(b, 3)?.querySelector(".acc-badge"))).toBe("ölçülemedi");
    expect(text(cell(b, 3)?.querySelector(".acc-problem"))).toBe(
      "Claude ölçüme cevap vermedi: usage probe timed out",
    );
    expect(cell(b, 5)?.querySelector(".acc-badge")?.getAttribute("data-tone")).toBe("warn");
    expect(text(cell(b, 5))).toBe("25 gün kaldı");

    expect(c?.hasAttribute("data-expired")).toBe(true);
    expect([text(cell(c, 1)), text(cell(c, 2)), text(cell(c, 3))]).toEqual(["—", "—", "ölçülmüyor"]);
    expect(text(cell(c, 5))).toBe("süresi doldu");
    expect(cell(c, 5)?.querySelector(".acc-badge")?.getAttribute("data-tone")).toBe("bad");

    const stats = [...container.querySelectorAll(".acc-stat")];
    expect(stats.map((stat) => text(stat.querySelector("strong")))).toEqual(["3", "2", "1", "2"]);
    expect(stats.map((stat) => stat.getAttribute("data-tone"))).toEqual([null, "bad", "alert", "warn"]);
    expect(text(stats[0]?.querySelector("small"))).toBe(
      "Sekme öndeyken 10 dakikada bir küçük bir haiku turuyla ölçülür",
    );
    expect(text(container.querySelector(".acc-foot p"))).toBe("1–3 / 3 hesap");
    expect(container.querySelector(".acc-pager")).toBeNull();
    expect(text(container.querySelector(".topbar-title"))).toBe("Hesaplar");
    expect(text(container.querySelector(".acc-intro h2"))).toBe("Claude hesapları");
  });

  test("a passed reset, an unknown percent, an older figure and a window that was never reported", async () => {
    const { port } = fakePort();
    const list = listOf(
      [
        account("a", {
          usage: [
            usage("five_hour", 0.5, NOW - 60_000),
            usage("seven_day", null, NOW + 2 * DAY_MS + 5 * HOUR),
          ],
        }),
        account("b", {
          usage: [
            usage("five_hour", 0.9, NOW + HOUR, { observedAt: NOW - 2 * HOUR }),
            usage("seven_day", 0.3, null, { observedAt: NOW - 60_000 }),
          ],
        }),
        account("c", {}),
        account("d", { usage: [usage("seven_day", 0.2, null)] }),
      ],
      null,
    );
    const container = await render(list, port);
    const [a, b, c, d] = rows(container);
    expect(text(cell(d, 1))).toBe("bildirilmedi");
    expect(cell(d, 1)?.querySelector("span")?.getAttribute("data-tip")).toBe(
      "Claude son ölçümde bu pencereyi bildirmedi",
    );
    expect(text(cell(a, 1))).toBe("sıfırlandı, yeni ölçüm bekleniyor");
    expect(cell(a, 1)?.querySelector(".acc-track")).toBeNull();
    expect(text(cell(a, 2))).toBe("2 gün 5 sa sonra sıfırlanır");
    expect(text(cell(b, 1)?.querySelector(".acc-pct"))).toBe("%90");
    expect(text(cell(b, 1)?.querySelector(".acc-sub"))).toBe("1 sa sonra sıfırlanır · 2 sa önce ölçüldü");
    expect(text(cell(b, 2)?.querySelector(".acc-pct"))).toBe("%30");
    expect(cell(b, 2)?.querySelector(".acc-sub")).toBeNull();
    expect(text(cell(b, 3))).toBe("1 dk önce");
    expect(text(cell(c, 3))).toBe("henüz yok");
    expect(text(container.querySelector(".acc-stat small"))).toBe("Claude turlarında ölçülür");
    expect(text(container.querySelectorAll(".acc-stat strong")[1])).toBe("1");
  });

  test("stat cards and the filter pick rows, search folds Turkish letters, and pages hold fifteen rows", async () => {
    const { port, calls } = fakePort();
    const accounts = Array.from({ length: 20 }, (_, index) =>
      account(`n${index + 1}`, {
        label: index === 3 ? "İŞ hesabı" : `Hesap ${index + 1}`,
        usage: index % 5 === 0 ? [usage("five_hour", 0.95, NOW + HOUR)] : [],
      }),
    );
    const container = await render(listOf(accounts), port);
    expect(rows(container)).toHaveLength(15);
    expect(text(container.querySelector(".acc-foot p"))).toBe("1–15 / 20 hesap");
    const pager = container.querySelector(".acc-pager");
    expect([...(pager?.querySelectorAll("button") ?? [])].map(text)).toEqual(["‹", "1", "2", "›"]);
    expect(pager?.querySelector<HTMLButtonElement>('[aria-label="Önceki sayfa"]')?.disabled).toBe(true);
    await click(button(container, "2"));
    expect(rows(container).map((row) => text(row.querySelector(".acc-pos")))).toEqual([
      "16",
      "17",
      "18",
      "19",
      "20",
    ]);
    expect(text(container.querySelector(".acc-foot p"))).toBe("16–20 / 20 hesap");
    await click(rows(container)[0]?.querySelector('[data-tip="Yukarı al"]'));
    expect(calls.at(-1)).toStartWith("order n1,n2,n3,n4,n5,n6,n7,n8,n9,n10,n11,n12,n13,n14,n16,n15,n17");

    await click(container.querySelectorAll(".acc-stat")[1]);
    expect(container.querySelector<HTMLInputElement>('.acc-seg input[value="hot"]')?.checked).toBe(true);
    expect(rows(container).map((row) => text(row.querySelector(".acc-name")))).toEqual([
      "Hesap 1",
      "Hesap 6",
      "Hesap 11",
      "Hesap 16",
    ]);
    expect(container.querySelector(".acc-pager")).toBeNull();
    await click(container.querySelector('.acc-seg input[value=""]'));
    await type(container.querySelector(".acc-search input"), "iş");
    expect(rows(container).map((row) => text(row.querySelector(".acc-name")))).toEqual(["İŞ hesabı"]);
    await type(container.querySelector(".acc-search input"), "yok böyle");
    expect(rows(container)).toHaveLength(0);
    expect(text(container.querySelector(".acc-empty h3"))).toBe("Eşleşen hesap yok");
    expect(text(container.querySelector(".acc-foot p"))).toBe("0–0 / 0 hesap");
  });

  test("moving, changing machines and deleting on a second click", async () => {
    const { port, calls } = fakePort();
    const container = await render(listOf([account("a"), account("b")]), port);
    await click(rows(container)[0]?.querySelector('[data-tip="Aşağı al"]'));
    expect(calls).toEqual(["order b,a"]);

    await click(rows(container)[1]?.querySelector(".acc-edit"));
    const panel = document.body.querySelector(".acc-pop");
    const boxes = [...(panel?.querySelectorAll<HTMLInputElement>("input[type=checkbox]") ?? [])];
    expect(boxes.map((box) => box.checked)).toEqual([true, false]);
    await click(boxes[0]);
    await click(boxes[1]);
    await click(button(panel ?? document.body, "Makineleri kaydet"));
    expect(calls.at(-1)).toBe("copies b g2");
    expect(document.body.querySelector(".acc-pop")).toBeNull();

    const remove = rows(container)[0]?.querySelector<HTMLButtonElement>(".acc-del");
    expect(remove?.getAttribute("aria-label")).toBe("Hesap a hesabını sil");
    await click(remove);
    expect(remove?.hasAttribute("data-armed")).toBe(true);
    expect(text(remove)).toBe("Emin misin?");
    expect(calls).toHaveLength(2);
    await click(remove);
    expect(calls.at(-1)).toBe("remove a");
    expect(text(container.querySelector(".acc-note.tone-warn"))).toContain("build");
  });

  test("after deleting, the page says how many sessions still work with the account", async () => {
    const { port } = fakePort();
    const container = await render(listOf([account("a")]), port);
    const said = async (count: number) => {
      port.setRunning(count);
      const remove = rows(container)[0]?.querySelector(".acc-del");
      await click(remove);
      await click(remove);
      return [...container.querySelectorAll(".acc-main > .acc-note")].map(text);
    };
    const left =
      "Bu makinelere ulaşılamadı, jeton hâlâ orada: build. Hub silmeyi kendiliğinden yeniden dener.";
    expect(await said(0)).toEqual([left]);
    expect(await said(1)).toEqual([
      left,
      "1 oturum hâlâ bu hesapla çalışıyor; hemen bitirmek için onu durdur.",
    ]);
    expect(await said(2)).toEqual([
      left,
      "2 oturum hâlâ bu hesapla çalışıyor; hemen bitirmek için onları durdur.",
    ]);
  });

  test("the pasted token is hidden by the page, not by a password field a browser would save", async () => {
    const { port } = fakePort();
    const container = await render(listOf([]), port);
    await click(button(container, "Hesap ekle"));
    const dialog = document.body.querySelector('[role="dialog"]');
    await click(button(dialog ?? document.body, "Jeton yapıştır"));
    expect(dialog?.querySelectorAll("input[type=password]").length).toBe(0);
    const field = dialog?.querySelector("input.acc-token");
    expect(
      ["type", "name", "autocomplete", "spellcheck", "autocapitalize"].map((name) =>
        field?.getAttribute(name),
      ),
    ).toEqual(["text", null, "off", "false", "none"]);
    const css = await Bun.file(new URL("./styles.css", import.meta.url)).text();
    expect(css).toMatch(/\.acc-token \{[^}]*-webkit-text-security: disc;/);
  });

  test("the add dialog sends a pasted token to the chosen machines and says when it is done", async () => {
    const { port, calls } = fakePort();
    const container = await render(listOf([]), port);
    expect(text(container.querySelector(".acc-empty h3"))).toBe("Henüz hesap yok");
    expect(
      [".acc-stats", ".acc-board"].map((part) => container.querySelector<HTMLElement>(part)?.hidden),
    ).toEqual([true, true]);
    await click(button(container, "Hesap ekle"));
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(text(dialog?.querySelector("h2"))).toBe("Hesap ekle");
    await click(button(dialog ?? document.body, "Jeton yapıştır"));
    await type(dialog?.querySelector(".acc-add .field input:not([type])") ?? null, "İş");
    const boxes = [...(dialog?.querySelectorAll<HTMLInputElement>(".acc-add input[type=checkbox]") ?? [])];
    expect(boxes.map((box) => box.checked)).toEqual([true, true]);
    await click(boxes[1]);
    await type(dialog?.querySelector("input.acc-token") ?? null, "sk-ant-oat01-xyz");
    await act(async () => {
      const form = dialog?.querySelector("form.acc-flow");
      if (form instanceof HTMLFormElement) {
        form.requestSubmit();
      }
    });
    expect(calls).toEqual(['add sk-ant-oat01-xyz {"label":"İş","grantIds":["g1"]}']);
    expect(dialog?.querySelector("form.acc-flow")).not.toBeNull();
    await act(async () => root?.render(page(listOf([account("new", { measuredAt: NOW })]), port)));
    expect(text(dialog?.querySelector(".acc-note.tone-ok"))).toBe("Hesap eklendi ve çalışıyor.");
    await click(button(dialog ?? document.body, "Kapat"));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  test("a token that Claude refuses at once is told in the add dialog, not in a list elsewhere", async () => {
    const { port } = fakePort();
    const container = await render(listOf([]), port);
    await click(button(container, "Hesap ekle"));
    const dialog = document.body.querySelector('[role="dialog"]') ?? document.body;
    await click(button(dialog, "Jeton yapıştır"));
    await type(dialog.querySelector("input.acc-token"), "sk-ant-oat01-xyz");
    await click(button(dialog, "Jetonu kaydet"));
    const refused = account("new", {
      measureError: { at: NOW, message: "x", reason: { problem: "measure_failed", params: { detail: "§" } } },
    });
    await act(async () => root?.render(page(listOf([refused]), port)));
    expect(text(dialog.querySelector('[role="alert"]'))).toBe("Claude ölçüme cevap vermedi: §");
    expect(dialog.querySelector(".tone-ok")).toBeNull();
    expect(button(dialog, "Kapat")).toBeDefined();
  });

  test("the add dialog starts with only the preselected machines ticked", async () => {
    const { port, calls } = fakePort();
    const container = await render(listOf([]), port, grants, new Set(["g1"]));
    await click(button(container, "Hesap ekle"));
    const dialog = document.body.querySelector('[role="dialog"]');
    const boxes = [...(dialog?.querySelectorAll<HTMLInputElement>(".acc-add input[type=checkbox]") ?? [])];
    expect(boxes.map((box) => box.checked)).toEqual([true, false]);
    await click(button(dialog ?? document.body, "Girişi başlat"));
    expect(calls).toEqual(['start g1 {"grantIds":["g1"]}']);
  });

  test("the add dialog starts with the machines where Claude was found and signs in on the first of them", async () => {
    const { port, calls } = fakePort();
    const machines = [
      { id: "g0", spaceId: "s1", machineName: "apps", osUser: "ops", claudeVersion: null },
      { id: "g1", spaceId: "s1", machineName: "build", osUser: "dev", claudeVersion: "2.1.357" },
      { id: "g2", spaceId: "s1", machineName: "lab", osUser: "dev", claudeVersion: "2.1.357" },
    ];
    const container = await render(listOf([]), port, machines);
    await click(button(container, "Hesap ekle"));
    const dialog = document.body.querySelector('[role="dialog"]');
    const boxes = [...(dialog?.querySelectorAll<HTMLInputElement>(".acc-add input[type=checkbox]") ?? [])];
    expect(boxes.map((box) => box.checked)).toEqual([false, true, true]);
    expect(dialog?.querySelector(".acc-check")?.textContent).toContain("Claude henüz bulunmadı");
    await click(button(dialog ?? document.body, "Girişi başlat"));
    expect(calls).toEqual(['start g1 {"grantIds":["g1","g2"]}']);
  });

  test("the browser sign-in shows the link, sends the code, reports a failure and closing cancels a running one", async () => {
    const { port, calls } = fakePort();
    const container = await render(listOf([]), port);
    await click(button(container, "Hesap ekle"));
    const dialog = () => document.body.querySelector('[role="dialog"]') ?? document.body;
    await click(button(dialog(), "Girişi başlat"));
    expect(calls).toEqual(['start g1 {"grantIds":["g1","g2"]}']);
    expect(dialog().querySelector(".acc-login")).toBeNull();
    await act(async () => Bun.sleep(650));
    expect(text(dialog().querySelector(".acc-login .acc-note"))).toContain("başlatılıyor");
    port.setLogin({ state: "waiting_code", url: "https://claude.ai/oauth/authorize?x=1" });
    await act(async () => Bun.sleep(20));
    const link = dialog().querySelector<HTMLAnchorElement>(".acc-login a");
    expect([link?.href, link?.target, link?.rel]).toEqual([
      "https://claude.ai/oauth/authorize?x=1",
      "_blank",
      "noopener noreferrer",
    ]);
    expect(text(dialog().querySelector(".acc-hint-line"))).toContain("gizli pencerede");
    const submit = () =>
      act(async () => {
        const form = dialog().querySelector("form.acc-login");
        if (form instanceof HTMLFormElement) {
          form.requestSubmit();
        }
      });
    await type(dialog().querySelector(".acc-login input"), " kod-123 ");
    await submit();
    expect(calls.at(-1)).toBe("code l1 kod-123");
    port.setLogin({ state: "waiting_code", reason: { problem: "login_half_code" } });
    await act(async () => Bun.sleep(20));
    expect(text(dialog().querySelector('.acc-login [role="alert"]'))).toBe(
      "Bu, kodun tamamı değil.Ortadaki # dahil hepsini kopyala.",
    );
    port.setLogin({ reason: undefined });
    await type(dialog().querySelector(".acc-login input"), " kod-123#456 ");
    await submit();
    expect(calls.at(-1)).toBe("code l1 kod-123#456");
    expect(text(dialog().querySelector(".acc-login"))).not.toContain("Kod kontrol ediliyor");
    await act(async () => Bun.sleep(650));
    expect(dialog().querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(text(dialog().querySelector(".acc-login"))).toContain("Kod kontrol ediliyor");
    port.setLogin({
      state: "failed",
      error: "claude did not accept the code",
      reason: { problem: "login_code_refused" },
    });
    await act(async () => Bun.sleep(650));
    expect(text(dialog().querySelector('[role="alert"]'))).toBe(
      "Claude bu kodu kabul etmedi.Yeni bağlantıyı aç.",
    );
    port.setLogin({
      state: "waiting_code",
      url: "https://claude.ai/oauth/authorize?x=2",
      error: null,
      reason: undefined,
    });
    await click(button(dialog(), "Tekrar dene"));
    expect(dialog().querySelector<HTMLAnchorElement>(".acc-login a")?.href).toBe(
      "https://claude.ai/oauth/authorize?x=2",
    );
    await click(dialog().querySelector(".dialog-x"));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => Bun.sleep(5));
    expect(calls.at(-1)).toBe("cancel l1");
  });

  test("a machine without Claude shows the line that installs it, and an ended sign-in is told once", async () => {
    const { port } = fakePort();
    const container = await render(listOf([]), port);
    await click(button(container, "Hesap ekle"));
    const dialog = () => document.body.querySelector('[role="dialog"]') ?? document.body;
    port.setLogin({
      state: "failed",
      reason: { problem: "login_no_claude", params: { machine: "dev-box" } },
    });
    await click(button(dialog(), "Girişi başlat"));
    expect(text(dialog().querySelector(".problem-text > p"))).toBe(
      "dev-box makinesinde Claude Code kurulu değil.",
    );
    expect(text(dialog().querySelector(".copy-line code"))).toBe(
      "curl -fsSL https://claude.ai/install.sh | bash",
    );
    let asked = 0;
    port.setLogin({ state: "waiting_code", url: "https://claude.ai/x", reason: undefined });
    port.loginState = async () => {
      asked += 1;
      throw new HubError("not_found", "no such login", false, { problem: "login_gone" });
    };
    await click(button(dialog(), "Tekrar dene"));
    await act(async () => Bun.sleep(60));
    expect(asked).toBe(1);
    expect(text(dialog().querySelector('[role="alert"]'))).toBe("Bu giriş sona erdi.Yeniden başlat.");
    expect(button(dialog(), "Girişi başlat")?.disabled).toBe(false);
  });

  test("a refused token is told in the dialog until the text changes", async () => {
    const { port } = fakePort();
    port.addToken = async () => {
      throw new HubError("invalid", "this is not a token", false, { problem: "not_a_token" });
    };
    const container = await render(listOf([]), port);
    await click(button(container, "Hesap ekle"));
    const dialog = document.body.querySelector('[role="dialog"]') ?? document.body;
    await click(button(dialog, "Jeton yapıştır"));
    await type(dialog.querySelector("input.acc-token"), "sk-ant-api03-xyz");
    await click(button(dialog, "Jetonu kaydet"));
    expect(text(dialog.querySelector('[role="alert"]'))).toBe("Bu bir Claude giriş jetonu değil.");
    await type(dialog.querySelector("input.acc-token"), "sk-ant-oat01-xyz");
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    for (const box of dialog.querySelectorAll<HTMLInputElement>(".acc-add input[type=checkbox]")) {
      await click(box);
    }
    expect(button(dialog, "Jetonu kaydet")?.disabled).toBe(true);
    expect(text(dialog.querySelector('.acc-hint-line[data-tone="bad"]'))).toBe("En az bir makine işaretle.");
  });

  test("while loading it waits, and without a machine the add dialog says why and leads on", async () => {
    const { port } = fakePort();
    const container = await render(null, port, []);
    expect(container.querySelector(".acc-none") === null).toBe(true);
    expect(container.querySelector('.acc-stat[data-pending="true"]') === null).toBe(false);
    await act(async () => Bun.sleep(650));
    expect(text(container.querySelector(".acc-none .acc-note"))).toBe("Hesaplar yükleniyor…");
    expect(container.querySelector<HTMLElement>(".acc-first")).toBeNull();
    await click(button(container, "Hesap ekle"));
    expect(text(document.body.querySelector('[role="dialog"] .acc-lead'))).toStartWith(
      "Önce bir makine ekle.",
    );
  });

  test("without a machine the empty page says to add one first", async () => {
    const { port } = fakePort();
    const container = await render(listOf([]), port, []);
    expect(text(container.querySelector(".acc-empty p"))).toStartWith("Önce bir makine ekle.");
    act(() => root?.unmount());
    const ready = await render(listOf([]), port);
    expect(text(ready.querySelector(".acc-empty p"))).toStartWith("İlk Claude hesabını ekle.");
    expect(ready.querySelector(".acc-first .btn-primary")?.textContent).toBe("Hesap ekle");
  });

  test("a slow load keeps its note a moment so the rows do not flash in right after it", async () => {
    const { port } = fakePort();
    const container = await render(null, port);
    await act(async () => Bun.sleep(650));
    expect(text(container.querySelector(".acc-none .acc-note"))).toBe("Hesaplar yükleniyor…");
    const list = listOf([account("a1", { label: "Birinci" })]);
    await act(async () =>
      root?.render(
        <AccountsPage
          i18n={i18n}
          list={list}
          grants={grants}
          now={NOW}
          port={port}
          onFailed={() => undefined}
          onToggleSidebar={() => undefined}
          pollMs={5}
        />,
      ),
    );
    expect(container.querySelectorAll("tbody tr:not(.acc-none)").length).toBe(0);
    await act(async () => Bun.sleep(700));
    expect(container.querySelector(".acc-none") === null).toBe(true);
    expect(container.querySelectorAll("tbody tr:not(.acc-none)").length).toBe(1);
  });
});
