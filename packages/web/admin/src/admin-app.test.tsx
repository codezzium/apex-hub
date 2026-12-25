import { afterEach, describe, expect, test } from "bun:test";
import { type HostCheck, type HostTask, type HostUpkeep, HubError } from "@apex-hub/protocol";
import { createI18n, LOCALES, problemCatalog, Toaster } from "@apex-hub/web-kit";
import { pickOption, settleKit } from "@apex-hub/web-kit/testing";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AdminPage } from "./admin-app";
import type { AdminApi, OverviewInfo, SpaceInfo, UpdatesInfo } from "./api";
import { ADMIN_STRINGS } from "./strings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("admin", l, ADMIN_STRINGS[l]);
    value.add(
      "problem",
      l,
      problemCatalog({
        update_failed_text: ["claude update şunu yazıp durdu: {detail}"],
        container_failed: ["Container kurulamadı: {detail}"],
        host_members_changed: ["Şu container'lar aynen kalmadı: {names}."],
        host_77: ["Diskte yeterli yer yok."],
        person_gone: ["Bu kişi artık yok.", "Kişi listesine dön."],
        admin_only: ["Sen artık admin değilsin."],
        machine_away: ["{machine} makinesine ulaşılamıyor.", "Açık olduğuna bak."],
      }),
    );
  }
  return value;
})();

const personal = (id: string, name: string): SpaceInfo => ({
  space: { id, kind: "personal", name },
  members: [],
  machines: [],
});

function fakeApi() {
  const calls: string[] = [];
  let overview: OverviewInfo = {
    hubId: "hub1",
    people: [
      {
        id: "u1",
        username: "ayse",
        displayName: "Ayşe",
        admin: false,
        hasPassword: false,
        grants: 1,
        teams: 1,
      },
      {
        id: "u0",
        username: "kurucu",
        displayName: "Kurucu",
        admin: true,
        hasPassword: true,
        grants: 0,
        teams: 0,
      },
    ],
    spaces: [
      personal("sp1", "Ayşe"),
      {
        space: { id: "sp2", kind: "team", name: "Acme" },
        members: [
          { userId: "u1", username: "ayse", displayName: "Ayşe", role: "owner", status: "active" },
          { userId: "u3", username: "deniz", displayName: "Deniz", role: "member", status: "invited" },
        ],
        machines: [
          {
            id: "m1",
            name: "dev box",
            hostName: "10.0.0.5",
            isHubHost: false,
            kind: "host",
            state: "ready",
            stateNote: null,
            hostMachine: null,
            facts: {
              checkedAt: 1,
              cpus: 4,
              memTotal: 8 * 1024 ** 3,
              memFree: 2 * 1024 ** 3,
              diskTotal: 100 * 1024 ** 3,
              diskFree: 40 * 1024 ** 3,
              poolTotal: null,
              poolFree: null,
            },
            pool: null,
            containers: [],
            leftovers: 0,
            job: null,
            upkeep: null,
            grants: [
              {
                id: "g1",
                userId: "u1",
                username: "ayse",
                displayName: "Ayşe",
                osUser: "dev",
                claudeVersion: "2.1.337",
                checkedAt: 1,
                shared: false,
                incus: null,
              },
            ],
          },
        ],
      },
    ],
  };
  let updates: UpdatesInfo = {
    latest: "2.1.353",
    checkedAt: 1,
    error: null,
    running: false,
    everyMinutes: 60,
    targets: [
      {
        machineId: "m1",
        machineName: "dev box",
        osUser: "dev",
        from: "2.1.353",
        to: "2.1.353",
        state: "current",
        message: null,
        at: 1,
      },
      {
        machineId: "m2",
        machineName: "far",
        osUser: "ops",
        from: "2.1.340",
        to: "2.1.353",
        state: "failed",
        message: "npm error EACCES",
        reason: { problem: "update_failed_text", params: { detail: "npm error EACCES" } },
        at: 1,
      },
    ],
  };
  let checked: HostCheck | null = null;
  const api: AdminApi & {
    setOverview(next: OverviewInfo): void;
    setCheck(next: HostCheck): void;
    setUpdates(patch: Partial<UpdatesInfo["targets"][number]>): void;
  } = {
    setUpdates: (patch) => {
      updates = {
        ...updates,
        targets: updates.targets.map((target) =>
          target.machineId === "m2" ? { ...target, ...patch } : target,
        ),
      };
    },
    setOverview: (next) => {
      overview = next;
    },
    setCheck: (next) => {
      checked = next;
    },
    overview: async () => overview,
    setAdmin: async (userId, admin) => {
      calls.push(`setAdmin ${userId} ${admin}`);
      overview = {
        ...overview,
        people: overview.people.map((entry) => (entry.id === userId ? { ...entry, admin } : entry)),
      };
    },
    markHubHost: async (machineId, flag) => {
      calls.push(`hubHost ${machineId} ${flag}`);
    },
    refreshMachine: async (machineId) => {
      calls.push(`refresh ${machineId}`);
    },
    removeMachine: async (machineId, confirm) => {
      calls.push(`removeMachine ${machineId} ${confirm ?? "-"}`);
      return [];
    },
    createPerson: async (input) => {
      calls.push(`createPerson ${JSON.stringify(input)}`);
      return {
        person: {
          id: "u2",
          username: input.username,
          displayName: input.username,
          admin: false,
          hasPassword: false,
          grants: 0,
          teams: 0,
        },
        link: "tok_new_person_link",
      };
    },
    resetLink: async (userId) => {
      calls.push(`reset ${userId}`);
      return "tok_reset_link";
    },
    deletePerson: async (userId, confirm) => {
      calls.push(`deletePerson ${userId} ${confirm}`);
      return [];
    },
    removeGrant: async (grantId, confirm) => {
      calls.push(`removeGrant ${grantId} ${confirm ?? "-"}`);
      return ["dev box"];
    },
    deleteTeam: async (spaceId, confirm) => {
      calls.push(`deleteTeam ${spaceId} ${confirm}`);
      return [];
    },
    preview: async () => ({ busy: 1, looping: 0, idle: 0 }),
    log: async () => [
      {
        id: "l3",
        ts: 90_000_000,
        adminId: "u0",
        action: "grant.remove",
        detail: { username: "ayse", machine: "dev box", osUser: "dev" },
      },
      {
        id: "l2",
        ts: 2,
        adminId: "gone",
        action: "person.deleteFailed",
        detail: { username: "mert", error: "disk full" },
      },
      { id: "l1", ts: 1, adminId: "u0", action: "person.rename", detail: { username: "ayse" } },
    ],
    setPool: async (input) => {
      calls.push(`setPool ${JSON.stringify(input)}`);
    },
    stopPool: async (machineId) => {
      calls.push(`stopPool ${machineId}`);
    },
    hostCheck: async (machineId, task, way) => {
      calls.push(`hostCheck ${machineId} ${task} ${JSON.stringify(way)}`);
      if (checked === null) {
        throw new Error("no check");
      }
      return checked;
    },
    hostRun: async (input) => {
      calls.push(`hostRun ${JSON.stringify(input)}`);
    },
    containerTargets: async () => ({
      people: [
        { id: "u0", username: "kurucu", displayName: "Kurucu" },
        { id: "u3", username: "selin", displayName: "Selin" },
      ],
      teams: [{ id: "sp2", name: "Acme" }],
    }),
    createContainer: async (input) => {
      calls.push(`createContainer ${JSON.stringify(input)}`);
      return input.name;
    },
    claudeUpdates: async () => updates,
    checkClaudeUpdates: async () => {
      calls.push("checkClaudeUpdates");
      updates = {
        ...updates,
        targets: updates.targets.map((target) =>
          target.state === "failed" ? { ...target, state: "updated", message: null } : target,
        ),
      };
      return updates;
    },
  };
  return { api, calls };
}

let go: (path: string) => void = () => undefined;

function Hub({ api, start }: { readonly api: AdminApi; readonly start: string }) {
  const [path, setPath] = useState(start);
  go = setPath;
  return <AdminPage i18n={i18n} api={api} meId="u0" path={path} onPath={setPath} />;
}

async function render(api: AdminApi, path = "") {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<Hub api={api} start={path} />));
  await act(async () => Bun.sleep(1));
  return container;
}

const visit = async (path: string) => {
  await act(async () => go(path));
};

const row = (container: ParentNode, name: string) =>
  [...container.querySelectorAll<HTMLAnchorElement>("a.adm-row")].find(
    (item) => item.querySelector(".adm-row-name > span")?.textContent === name,
  );

const names = (container: ParentNode) =>
  [...container.querySelectorAll("a.adm-row .adm-row-name > span:first-child")].map(
    (item) => item.textContent,
  );

const section = (container: ParentNode, title: string) =>
  [...container.querySelectorAll(".adm-sec")].find(
    (item) => item.querySelector("h2")?.textContent === title,
  ) ?? null;

const wake = async () => {
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Bun.sleep(1);
  });
};

const click = async (element: Element | null | undefined) => {
  await act(async () => (element as HTMLElement | null)?.click());
};

const type = async (element: Element | null | undefined, value: string) => {
  await act(async () => {
    const proto =
      element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
    element?.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
};

const button = (container: ParentNode, text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === text);

const submit = async (form: Element | null | undefined) => {
  await act(async () => (form as HTMLFormElement | null)?.requestSubmit());
};

describe("admin console", () => {
  test("the front page lists hosts by name, says calmly that nothing is urgent, and every row leads to its page", async () => {
    const { api } = fakeApi();
    const container = await render(api);
    expect(container.querySelector("h1")?.textContent).toBe("Yönetim");
    expect([...container.querySelectorAll(".adm-tabs a")].map((tab) => tab.getAttribute("href"))).toEqual([
      "#/admin",
      "#/admin/people",
      "#/admin/claude",
      "#/admin/log",
    ]);
    expect(container.querySelector(".adm-tabs [aria-current]")?.textContent).toBe("Makineler");
    expect(container.querySelector(".adm-headline")?.textContent).toBe("Seni bekleyen iş yok.");
    expect(names(container)).toEqual(["dev box"]);
    expect(row(container, "dev box")?.getAttribute("href")).toBe("#/admin/machines/m1");
    expect(row(container, "dev box")?.querySelector(".adm-row-sub")?.textContent).toBe("Acme");
    expect(container.querySelector(".adm-body button")).toBeNull();
    expect(container.querySelector("input")).toBeNull();
  });

  test("a machine's page shows its resources, who gets in, and marks the hub machine", async () => {
    const { api, calls } = fakeApi();
    const container = await render(api, "/machines/m1");
    expect(container.querySelector("h1")?.textContent).toBe("dev box");
    expect(container.querySelector(".adm-back")?.getAttribute("href")).toBe("#/admin");
    expect(container.querySelector(".adm-about")?.textContent).toBe("Acme10.0.0.54 çekirdek");
    expect(container.querySelector(".adm-about a")?.getAttribute("href")).toBe("#/admin/teams/sp2");
    expect(container.querySelector(".adm-status")?.textContent).toBe("Yapılacak bir şey yok.");
    expect([...container.querySelectorAll(".adm-use")].map((item) => item.textContent)).toEqual([
      "Bellek2 GB boş/ 8 GB",
      "Disk40 GB boş/ 100 GB",
    ]);
    const access = section(container, "Kim giriyor");
    expect([...(access?.querySelectorAll(".adm-access") ?? [])].map((item) => item.textContent)).toEqual([
      "AyşedevClaude 2.1.337",
    ]);
    expect(section(container, "Container'lar")?.textContent).toContain(
      "Container ayarını yalnız bu alanı yöneten bir admin yapabilir.",
    );
    expect(button(container, "Container'a hazırla")).toBeUndefined();
    await click(section(container, "Ayarlar")?.querySelector('[role="switch"]'));
    expect(calls.at(-1)).toBe("hubHost m1 true");
    const measure = container.querySelector<HTMLButtonElement>('button[aria-label="Yeniden ölç"]');
    await click(measure);
    await act(async () => Bun.sleep(1));
    expect(calls.at(-1)).toBe("refresh m1");
    expect(measure?.disabled).toBe(false);
  });

  test("a machine that cannot be reached is never nothing to do, and measuring it again says why", async () => {
    const { api } = fakeApi();
    const base = await api.overview();
    const away = { problem: "machine_away", params: { machine: "dev box" } };
    api.setOverview({
      ...base,
      spaces: base.spaces.map((space) => ({
        ...space,
        machines: space.machines.map((item) => ({
          ...item,
          grants: item.grants.map((grant) => ({ ...grant, problem: away })),
        })),
      })),
    });
    const container = await render(api);
    const toasts = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => toasts.render(<Toaster closeLabel="Kapat" />));
    expect(container.querySelector(".adm-headline")?.textContent).not.toBe("Seni bekleyen iş yok.");
    expect(container.querySelector('.adm-row-note[data-tone="bad"]')?.textContent).toBe(
      "dev box makinesine ulaşılamıyor.",
    );
    await visit("/machines/m1");
    expect(container.querySelector(".adm-status-text")?.textContent).toBe("dev box makinesine ulaşılamıyor.");
    const access = [...container.querySelectorAll(".adm-access-claude")].map((entry) => entry.textContent);
    expect(access.length).toBeGreaterThan(0);
    for (const text of access) {
      expect(text).toEndWith("ulaşılamıyor");
    }
    await click(container.querySelector('button[aria-label="Yeniden ölç"]'));
    await settleKit();
    expect(document.body.querySelector(".toast-text")?.textContent).toBe(
      "Makine ölçülemedi.dev box makinesine ulaşılamıyor. Açık olduğuna bak.",
    );
    act(() => toasts.unmount());
  });

  test("a container that is being set up says so, one that failed says why, and coming back to the page shows what changed", async () => {
    const { api } = fakeApi();
    const base = await api.overview();
    const box = base.spaces[1]?.machines[0];
    if (box === undefined) {
      throw new Error("the fixture has no machine");
    }
    const withBox = (patch: Partial<typeof box>): void =>
      api.setOverview({
        ...base,
        spaces: [
          {
            space: { id: "sp1", kind: "personal", name: "Ayşe" },
            members: [],
            machines: [
              { ...box, id: "h1", name: "ev", containers: [{ id: "m1", name: "dev box" }] },
              { ...box, kind: "container", hostMachine: "ev", facts: null, hostName: null, ...patch },
            ],
          },
        ],
      });
    withBox({ state: "creating" });
    const container = await render(api);
    const note = () => row(container, "ev")?.querySelector(".adm-row-note");
    expect(names(container)).toEqual(["ev"]);
    expect(row(container, "ev")?.querySelector(".adm-row-sub")?.textContent).toBe("Ayşe · 1 container");
    expect(note()?.textContent).toBe("1 container kuruluyor");
    withBox({
      state: "failed",
      stateNote: "no room left",
      stateReason: { problem: "container_failed", params: { detail: "no room left" } },
    });
    await wake();
    expect([note()?.textContent, note()?.getAttribute("data-tone")]).toEqual([
      "1 container kurulamadı",
      "bad",
    ]);
    expect(container.querySelector(".adm-headline")?.textContent).toBe("1 makine seni bekliyor.");
    expect(container.querySelector(".adm-tabs .adm-dot")).not.toBeNull();
    await visit("/machines/h1");
    const hosted = section(container, "Container'lar");
    expect(names(hosted ?? container)).toEqual(["dev box"]);
    expect(button(container, "Kaldır…")?.disabled).toBe(true);
    expect(section(container, "Ayarlar")?.textContent).toContain("Önce üzerindeki container kaldırılmalı.");
    await visit("/machines/m1");
    expect(container.querySelector(".adm-about")?.textContent).toContain("ev üzerinde");
    expect(container.querySelector(".adm-status-text")?.textContent).toBe("Kurulamadı");
    await click(button(container, "Ayrıntı"));
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
      "Container kurulamadı: no room left",
    );
    withBox({});
    await wake();
    expect(container.querySelector(".adm-status-text")?.textContent).toBe("Yapılacak bir şey yok.");
  });

  test("a long list can be searched, containers included, and the words stay when coming back", async () => {
    const { api } = fakeApi();
    const base = await api.overview();
    const box = base.spaces[1]?.machines[0];
    if (box === undefined) {
      throw new Error("the fixture has no machine");
    }
    const hosts = Array.from({ length: 10 }, (_, index) => ({
      ...box,
      id: `h${index + 1}`,
      name: index === 1 ? "CI-Runner" : `kutu-${index + 1}`,
      containers: index === 0 ? [{ id: "c1", name: "ada-1" }] : [],
    }));
    api.setOverview({
      ...base,
      spaces: [
        {
          space: { id: "sp1", kind: "personal", name: "Ayşe" },
          members: [],
          machines: [...hosts, { ...box, id: "c1", name: "ada-1", kind: "container", hostMachine: "kutu-1" }],
        },
      ],
    });
    const container = await render(api);
    expect(names(container)).toHaveLength(hosts.length);
    expect(names(container).slice(0, 3)).toEqual(["CI-Runner", "kutu-1", "kutu-3"]);
    await type(container.querySelector("input"), "ci-");
    expect(names(container)).toEqual(["CI-Runner"]);
    await type(container.querySelector("input"), "ADA");
    expect(names(container)).toEqual(["ada-1"]);
    expect(row(container, "ada-1")?.querySelector(".adm-row-sub")?.textContent).toBe(
      "Ayşe · kutu-1 üzerinde",
    );
    await visit("/machines/c1");
    await visit("");
    expect(names(container)).toEqual(["ada-1"]);
    await type(container.querySelector("input"), "kutu-1");
    expect(names(container)).toEqual(["kutu-1", "kutu-10"]);
    await type(container.querySelector("input"), "zzz");
    expect(container.querySelector(".adm-empty")?.textContent).toBe("Eşleşen makine yok.");
  });

  test("an admin passes admin rights on from a person's page, and cannot demote or delete themself there", async () => {
    const { api, calls } = fakeApi();
    const container = await render(api, "/people");
    expect(names(container)).toEqual(["Ayşe", "Kurucu", "Acme"]);
    expect(row(container, "Kurucu")?.textContent).toContain("@kurucu · sen");
    expect(row(container, "Kurucu")?.textContent).toContain("admin");
    expect(row(container, "Ayşe")?.querySelector(".adm-row-note")?.textContent).toBe("giriş bekliyor");
    expect(row(container, "Acme")?.querySelector(".adm-row-sub")?.textContent).toBe("1 kişi · 1 makine");
    await visit("/people/u1");
    expect(container.querySelector("h1")?.textContent).toBe("Ayşe");
    expect(names(section(container, "Makineleri") ?? container)).toEqual(["dev box"]);
    expect(row(container, "dev box")?.querySelector(".adm-row-sub")?.textContent).toBe("dev · Acme");
    expect(row(container, "Acme")?.querySelector(".adm-row-sub")?.textContent).toBe("sahip");
    const toggle = () => container.querySelector('[role="switch"]');
    expect(toggle()?.getAttribute("aria-checked")).toBe("false");
    await click(toggle());
    await act(async () => Bun.sleep(1));
    expect(calls).toContain("setAdmin u1 true");
    expect(toggle()?.getAttribute("aria-checked")).toBe("true");
    await visit("/people/u0");
    expect(section(container, "Ayarlar")?.textContent).toContain("Bu sensin.");
    expect(container.querySelector('.adm-body [role="switch"], .adm-body button')).toBeNull();
  });

  test("the Claude page shows the latest version, lists machines that did not follow and checks on request", async () => {
    const { api, calls } = fakeApi();
    const base = await api.overview();
    const box = base.spaces[1]?.machines[0];
    const [access] = box?.grants ?? [];
    if (box === undefined || access === undefined) {
      throw new Error("the fixture has no machine");
    }
    const container = await render(api, "/claude");
    expect(container.querySelector(".adm-headline")?.textContent).toBe("Claude her yerde güncel.");
    expect(container.querySelector(".adm-tabs .adm-dot")).toBeNull();
    api.setOverview({
      ...base,
      spaces: base.spaces.map((entry) =>
        entry.space.id === "sp2"
          ? {
              ...entry,
              machines: [
                ...entry.machines,
                {
                  ...box,
                  id: "m2",
                  name: "far",
                  grants: [{ ...access, id: "g2", osUser: "ops", claudeVersion: "2.1.340" }],
                },
              ],
            }
          : entry,
      ),
    });
    await wake();
    expect(container.querySelector(".adm-headline")?.textContent).toBe("1 makine kullanıcısı geride kaldı.");
    expect(container.querySelector(".adm-lead")?.textContent).toContain("Sürüm 2.1.353");
    expect(container.querySelector(".adm-tabs .adm-dot")).not.toBeNull();
    const rows = () => [...container.querySelectorAll("a.adm-row")].map((item) => item.textContent);
    expect(rows()).toEqual(["faropsGüncellenemedi (2.1.340)"]);
    expect(container.querySelector(".adm-row-foot")?.textContent).toBe(
      "claude update şunu yazıp durdu: npm error EACCES",
    );
    await visit("/machines/m2");
    const seen = () => container.querySelector(".adm-access-claude")?.textContent;
    expect(seen()).toBe("Güncellenemedi (2.1.340)");
    api.setUpdates({ state: "unreachable", message: "no route to host" });
    await wake();
    expect(seen()).toBe("Claude 2.1.340 · Ulaşılamadı");
    await visit("/claude");
    expect(container.querySelector(".adm-headline")?.textContent).toBe("1 makine kullanıcısına ulaşılamadı.");
    expect(container.querySelector(".adm-tabs .adm-dot")).toBeNull();
    api.setUpdates({ state: "updating", message: null });
    await wake();
    expect(container.querySelector(".adm-headline")?.textContent).toBe("Bakılıyor ve güncelleniyor…");
    api.setUpdates({ state: "failed", message: "npm error EACCES" });
    await wake();
    await click(button(container, "Şimdi kontrol et"));
    expect(calls.at(-1)).toBe("checkClaudeUpdates");
    expect(rows()).toEqual(["faropsGüncellendi 2.1.340 → 2.1.353"]);
    expect(container.querySelector(".adm-headline")?.textContent).toBe("Claude her yerde güncel.");
  });

  test("the log reads as sentences, grouped by day, with who did it", async () => {
    const { api } = fakeApi();
    const container = await render(api, "/log");
    expect(container.querySelectorAll(".adm-sec h2")).toHaveLength(2);
    const lines = [...container.querySelectorAll(".adm-log")].map((line) =>
      [...line.querySelectorAll(":scope > span")].map((part) => part.textContent),
    );
    expect(lines).toEqual([
      ["Erişim kaldırıldı: ayse, dev box (dev)", "Kurucu"],
      ["Kişi tam silinemedi: mert disk full", ""],
      ["person.rename ayse", "Kurucu"],
    ]);
  });

  test("a page whose machine, person or team is gone says so and leads back; an unknown path shows the machines", async () => {
    const { api } = fakeApi();
    const container = await render(api, "/machines/nope");
    expect(container.querySelector(".empty-title")?.textContent).toBe("Bu makine artık yok.");
    expect(container.querySelector(".empty a")?.getAttribute("href")).toBe("#/admin");
    await visit("/people/nope");
    expect(container.querySelector(".empty-title")?.textContent).toBe("Bu kişi artık yok.");
    await visit("/teams/nope");
    expect(container.querySelector(".empty-title")?.textContent).toBe("Bu takım artık yok.");
    await visit("/what/is/this");
    expect(names(container)).toEqual(["dev box"]);
  });

  const MINE: SpaceInfo["members"] = [
    { userId: "u0", username: "kurucu", displayName: "Kurucu", role: "owner", status: "active" },
  ];

  type HostPatch = Partial<
    Pick<SpaceInfo["machines"][number], "job" | "upkeep" | "pool" | "containers" | "leftovers">
  >;

  const hostSpace = (patch: HostPatch = {}, incus: string | null = null): SpaceInfo => ({
    space: { id: "sp0", kind: "personal", name: "Kurucu" },
    members: MINE,
    machines: [
      {
        id: "m0",
        name: "ev",
        hostName: "10.0.0.9",
        isHubHost: false,
        kind: "host",
        state: "ready",
        stateNote: null,
        hostMachine: null,
        facts: null,
        pool: null,
        containers: [],
        leftovers: 0,
        job: null,
        upkeep: null,
        ...patch,
        grants: [
          {
            id: "g0",
            userId: "u0",
            username: "kurucu",
            displayName: "Kurucu",
            osUser: "kurucu",
            claudeVersion: "2.1.353",
            checkedAt: 1,
            shared: false,
            incus: null,
          },
          ...(incus === null
            ? []
            : [
                {
                  id: "g9",
                  userId: "u0",
                  username: "kurucu",
                  displayName: "Kurucu",
                  osUser: "apex-incus",
                  claudeVersion: null,
                  checkedAt: 1,
                  shared: false,
                  incus,
                },
              ]),
        ],
      },
    ],
  });

  const checkOf = (task: HostTask, patch: Partial<HostCheck> = {}): HostCheck => ({
    task,
    access: "ok",
    detected: true,
    facts: {
      system: "Debian GNU/Linux 13 (trixie)",
      kernel: "6.12.0",
      arch: "amd64",
      freeBytes: 60 * 1024 ** 3,
      docker: true,
      incus: null,
      incusAdmins: [],
    },
    blockers: [],
    steps: [],
    needsRoom: false,
    running: null,
    update: null,
    containers: [],
    publicKey: "ssh-ed25519 AAAAkey hub",
    script: `echo ${task}`,
    args: ["f00d"],
    ...patch,
  });

  const UPKEEP: HostUpkeep = {
    checkedAt: 1,
    incus: {
      installed: "1:7.7-debian13-202612061644",
      newest: "1:7.8-debian13-202612181624",
      newer: true,
      byHub: true,
      held: true,
    },
    reboot: { running: "6.12.121+deb13-amd64", installed: "6.12.122+deb13-amd64" },
    autoUpdates: false,
  };

  const hostPage = async (first: SpaceInfo) => {
    const { api, calls } = fakeApi();
    const base = await api.overview();
    const show = (space: SpaceInfo): void => api.setOverview({ ...base, spaces: [space, ...base.spaces] });
    show(first);
    const container = await render(api, "/machines/m0");
    const card = () => container;
    const dialog = () => document.body.querySelector('[role="dialog"]');
    const press = async (where: ParentNode | null, text: string): Promise<void> => {
      await click(button(where ?? document.body, text));
      await act(async () => Bun.sleep(1));
    };
    return { api, calls, show, card, dialog, press };
  };

  test("an admin prepares an empty machine for containers: checks it, reads the plan, starts it and follows it", async () => {
    const { api, calls, show, card, dialog, press } = await hostPage(hostSpace());
    api.setCheck(
      checkOf("prepare", {
        steps: (["source", "incus", "storage", "user", "docker", "network", "selftest"] as const).map(
          (id) => ({ id, done: false }),
        ),
        needsRoom: true,
      }),
    );
    expect(button(card(), "Container havuzu yap")).toBeUndefined();
    await press(card(), "Container'a hazırla");
    expect(dialog()?.querySelector(".select-trigger")?.textContent).toContain(
      "kurucu olarak, şifresiz sudo ile",
    );
    await press(dialog(), "Makineyi incele");
    expect(calls.at(-1)).toBe('hostCheck m0 prepare {"kind":"sudo","grantId":"g0"}');
    const text = dialog()?.textContent ?? "";
    expect(text).toContain("Debian GNU/Linux 13 (trixie) · 6.12.0 · amd64");
    expect(text).toContain("Diskte 60 GB boş");
    expect(text).toContain("Burada Docker çalışıyor");
    expect(text).toContain("Incus paket kaynağını ekler (Zabbly, aylık kanal)");
    expect(text).toContain("yalnız sen onaylayınca güncellenir");
    expect(text).toContain("hiçbir diski biçimlendirmez");
    expect(button(dialog() ?? document.body, "Hazırlığı geri al")).toBeUndefined();
    const room = dialog()?.querySelector("input.input") as HTMLInputElement | null;
    expect(room?.value).toBe("30");
    await type(room, "40");
    await press(dialog(), "Komutları göster");
    expect(dialog()?.querySelector(".adm-script pre")?.textContent).toBe("echo prepare");
    show(
      hostSpace({
        job: {
          task: "prepare",
          state: "running",
          phase: "root",
          steps: ["check", "source"],
          checks: [],
          error: null,
          at: 1,
        },
      }),
    );
    await press(dialog(), "Hazırla");
    expect(calls.at(-1)).toBe(
      'hostRun {"machineId":"m0","task":"prepare","way":{"kind":"sudo","grantId":"g0"},"roomGb":40}',
    );
    expect(dialog()).toBeNull();
    const line = () => card().querySelector(".adm-status-text")?.textContent;
    expect(line()).toBe("Container'a hazırlanıyor: Root adımları");
    expect(card().querySelector(".adm-status .spin")).not.toBeNull();
    await press(card(), "İzle");
    expect(dialog()?.textContent).toContain("makine denetimi · paket kaynağı");
    await press(dialog(), "Kapat");

    show(
      hostSpace(
        {
          job: {
            task: "prepare",
            state: "done",
            phase: "selftest",
            steps: ["check", "done"],
            checks: [
              { name: "internet", ok: true },
              { name: "closed 10.0.0.9:22", ok: true },
            ],
            error: null,
            at: 2,
          },
        },
        "7.8",
      ),
    );
    await act(async () => Bun.sleep(2100));
    expect(line()).toBe("Container'a hazır; havuz yapılabilir.");
    expect(button(card(), "Container'a hazırla")).toBeUndefined();
    await press(card(), "Ayrıntı");
    expect(dialog()?.textContent).toContain("10.0.0.9:22 container'lara kapalı");
    await press(dialog(), "Container havuzu yap");
    expect(dialog()?.textContent).toContain("ev container havuzu");
  });

  test("a machine the hub cannot enter as root shows the key to add, and the manual way gives the exact commands", async () => {
    const { api, calls } = fakeApi();
    api.setCheck(checkOf("prepare", { access: "denied", detected: false, facts: null, needsRoom: true }));
    const base = await api.overview();
    api.setOverview({
      ...base,
      spaces: base.spaces.map((entry) => ({ ...entry, members: [...entry.members, ...MINE] })),
    });
    const container = await render(api, "/machines/m1");
    await click(button(container, "Container'a hazırla"));
    const dialog = () => document.body.querySelector('[role="dialog"]') ?? document.body;
    expect(dialog().querySelector(".select-trigger")?.textContent).toContain("SSH ile root olarak girsin");
    await click(button(dialog(), "Makineyi incele"));
    await act(async () => Bun.sleep(1));
    expect(calls.at(-1)).toBe('hostCheck m1 prepare {"kind":"root"}');
    expect(dialog().textContent).toContain("Hub root olarak giremedi");
    expect(dialog().querySelector(".adm-copy code")?.textContent).toBe(
      "install -d -m 700 /root/.ssh && echo 'ssh-ed25519 AAAAkey hub' >> /root/.ssh/authorized_keys",
    );
    expect(button(dialog(), "Hazırla")?.disabled).toBe(true);
    api.setCheck(
      checkOf("prepare", {
        access: "none",
        detected: false,
        facts: null,
        needsRoom: true,
        args: ["f00d", "ssh-ed25519 AAAAkey hub"],
      }),
    );
    expect(
      await pickOption(dialog().querySelector(".select-trigger"), "Komutları root olarak ben çalıştırırım"),
    ).toContain("Komutları root olarak ben çalıştırırım");
    await click(button(dialog(), "Makineyi incele"));
    await act(async () => Bun.sleep(1));
    expect(dialog().querySelector(".adm-script pre")?.textContent).toBe(
      [
        "cat > /root/apex-hub-prepare.sh <<'APEX_HUB_EOF'",
        "echo prepare",
        "APEX_HUB_EOF",
        "sh /root/apex-hub-prepare.sh apply 'f00d' 'ssh-ed25519 AAAAkey hub' 100",
      ].join("\n"),
    );
    await click(button(dialog(), "Çalıştırdım, devam et"));
    expect(calls.at(-1)).toBe(
      'hostRun {"machineId":"m1","task":"prepare","way":{"kind":"manual"},"roomGb":100}',
    );
  });

  test("a machine with an Incus of its own cannot be prepared, but shows how the hub can use that Incus", async () => {
    const { api, dialog, card, press } = await hostPage(hostSpace());
    api.setCheck(checkOf("prepare", { blockers: ["incus"], needsRoom: true }));
    await press(card(), "Container'a hazırla");
    await press(dialog(), "Makineyi incele");
    const text = dialog()?.textContent ?? "";
    expect(text).toContain("Incus zaten kurulu ve bu hub kurmamış");
    expect(dialog()?.querySelector(".adm-script pre")?.textContent).toContain(
      "usermod -aG incus-admin apex-incus\n",
    );
    expect(text).not.toContain("Sırayla ne yapacak");
    expect(button(dialog() ?? document.body, "Hazırla")?.disabled).toBe(true);
  });

  test("an admin sees what a container host needs and approves the exact Incus version it shows", async () => {
    const { api, calls, show, card, dialog, press } = await hostPage(
      hostSpace({ upkeep: UPKEEP, containers: [{ id: "c1", name: "kutu" }] }, "7.7"),
    );
    const line = () => card().querySelector(".adm-status-text")?.textContent;
    expect(line()).toBe("Yeniden başlatma bekliyor");
    await press(card(), "2 not daha");
    const notes = [...(dialog()?.querySelectorAll(".adm-notes > li") ?? [])];
    expect(notes.map((note) => note.querySelector("strong")?.textContent)).toEqual([
      "Yeniden başlatma bekliyor",
      "Yeni Incus var: 7.7 → 7.8",
      "Güvenlik güncellemesi kapalı",
    ]);
    expect(notes[0]?.textContent).toContain(
      "6.12.122+deb13-amd64 çekirdeği kuruldu, 6.12.121+deb13-amd64 çalışıyor.",
    );
    expect(notes[2]?.querySelector("code")?.textContent).toBe("apt-get install -y unattended-upgrades");
    expect(dialog()?.textContent).toContain("Makineden okundu:");
    await press(dialog(), "Yeniden bak");
    expect(calls.at(-1)).toBe("refresh m0");
    expect(button(card(), "Geri al…")).toBeUndefined();
    api.setCheck(
      checkOf("update", {
        steps: (["package", "network", "members", "selftest"] as const).map((id) => ({ id, done: false })),
        update: { from: UPKEEP.incus?.installed ?? "", to: UPKEEP.incus?.newest ?? "" },
        containers: ["kutu"],
        args: ["f00d", UPKEEP.incus?.newest ?? ""],
      }),
    );
    await press(dialog(), "Güncelle");
    expect(dialog()?.textContent).toContain("Incus eski sürüme geri dönemez");
    await press(dialog(), "Makineyi incele");
    expect(calls.at(-1)).toBe('hostCheck m0 update {"kind":"sudo","grantId":"g0"}');
    expect(dialog()?.textContent).toContain("Incus 7.7 → 7.8");
    expect(dialog()?.textContent).toContain("Buradaki container'lar: kutu");
    await press(dialog(), "Güncelle");
    expect(calls.at(-1)).toBe(
      'hostRun {"machineId":"m0","task":"update","way":{"kind":"sudo","grantId":"g0"},"target":"1:7.8-debian13-202612181624"}',
    );
    show(
      hostSpace(
        {
          upkeep: { ...UPKEEP, incus: null, reboot: null, autoUpdates: true },
          job: {
            task: "update",
            state: "failed",
            phase: "members",
            steps: ["check", "source", "package", "service", "done"],
            checks: [{ name: "members 3", ok: false }],
            error: "these containers did not come through unchanged: kutu",
            reason: { problem: "host_members_changed", params: { names: "kutu" } },
            at: 1,
          },
        },
        "7.8",
      ),
    );
    await wake();
    expect(line()).toBe("Incus güncellemesi durdu");
    expect(card().querySelector(".adm-status")?.getAttribute("data-tone")).toBe("bad");
    await press(card(), "Ayrıntı");
    expect(dialog()?.textContent).toContain("Güncelleme durdu: Şu container'lar aynen kalmadı: kutu.");
  });

  test("an Incus the hub did not install gets words instead of a button, and rebuilds of one version show their dates", async () => {
    const { card, dialog, press } = await hostPage(
      hostSpace(
        {
          upkeep: {
            checkedAt: 1,
            incus: {
              installed: "1:7.8-debian13-202612181624",
              newest: "1:7.8-debian13-202612221010",
              newer: true,
              byHub: false,
              held: false,
            },
            reboot: null,
            autoUpdates: null,
          },
        },
        "7.8",
      ),
    );
    expect(card().querySelector(".adm-status-text")?.textContent).toBe(
      "Yeni Incus var: 7.8 (18.12.2026) → 7.8 (22.12.2026)",
    );
    expect(button(card(), "Güncelle")).toBeUndefined();
    await press(card(), "Nasıl?");
    expect(dialog()?.textContent).toContain("Bu Incus'u hub kurmadı");
    expect(dialog()?.querySelector("code")?.textContent).toContain("--only-upgrade incus");
    expect(button(dialog() ?? card(), "Güncelle")).toBeUndefined();
  });

  test("a paused pool, leftovers and an unpinned Incus each say what to do", async () => {
    const pool = {
      openTo: "everyone" as const,
      teams: [],
      perPerson: 2,
      maxDiskGb: 40,
      maxCpus: 2,
      maxMemGb: 4,
      holder: "kurucu",
      manager: "apex-incus",
      blockers: ["mert (carol)"],
      active: false,
    };
    const { calls, show, card, dialog, press } = await hostPage(
      hostSpace(
        {
          pool,
          leftovers: 2,
          upkeep: {
            ...UPKEEP,
            reboot: null,
            autoUpdates: true,
            incus: { installed: "7.8", newest: "7.8", newer: false, byHub: true, held: false },
          },
        },
        "7.8",
      ),
    );
    const line = () => card().querySelector(".adm-status-text")?.textContent;
    expect(line()).toBe("Container havuzu durdu");
    expect(section(card(), "Container'lar")?.querySelector(".adm-lead")?.textContent).toBe(
      "Herkes açabilir · kişi başı 2 · container başına en çok 40 GB disk, 2 çekirdek, 4 GB bellekdurdu",
    );
    expect(button(card(), "Container aç")).toBeUndefined();
    await press(card(), "Ayrıntı");
    expect(dialog()?.textContent).toContain("Şunlar da çalıştırabiliyor: mert (carol).");
    expect(dialog()?.textContent).toContain("Incus sabit değil");
    await press(dialog(), "Kapat");
    show(hostSpace({ pool: { ...pool, active: true, blockers: [] }, leftovers: 2 }, "7.8"));
    await wake();
    expect(line()).toBe("Kaldırılan 2 container hâlâ duruyor");
    await press(card(), "Yeniden dene");
    expect(calls.at(-1)).toBe("refresh m0");
    expect(button(card(), "Container aç")).toBeDefined();
  });

  test("undoing a preparation takes the machine's name, also straight from the prepare dialog", async () => {
    const quiet: HostUpkeep = { ...UPKEEP, reboot: null, autoUpdates: true };
    const { api, calls, card, dialog, press } = await hostPage(hostSpace({ upkeep: quiet }, "7.8"));
    api.setCheck(
      checkOf("undo", {
        steps: (["objects", "dockerRule", "account", "packages"] as const).map((id) => ({ id, done: false })),
      }),
    );
    await press(card(), "Geri al…");
    await press(dialog(), "Makineyi incele");
    expect(calls.at(-1)).toBe('hostCheck m0 undo {"kind":"sudo","grantId":"g0"}');
    expect(dialog()?.textContent).toContain("apex-incus kullanıcısını siler");
    const remove = () => button(dialog() ?? document.body, "Kaldır");
    expect(remove()?.disabled).toBe(true);
    await type(dialog()?.querySelector("input.input"), "ev");
    expect(remove()?.disabled).toBe(false);
    await click(remove());
    expect(calls.at(-1)).toBe(
      'hostRun {"machineId":"m0","task":"undo","way":{"kind":"sudo","grantId":"g0"},"confirm":"ev"}',
    );
  });

  test("a half-finished preparation can be taken away from its own dialog", async () => {
    const { api, card, dialog, press } = await hostPage(
      hostSpace({
        job: {
          task: "prepare",
          state: "failed",
          phase: "root",
          steps: ["check", "source"],
          checks: [],
          error: "the disk has too little room",
          reason: { problem: "host_77" },
          at: 1,
        },
      }),
    );
    api.setCheck(checkOf("prepare", { steps: [{ id: "source", done: true }], needsRoom: true }));
    expect(section(card(), "Container'lar")?.textContent).toContain("Hazırlık henüz bitmedi.");
    await press(card(), "Ayrıntı");
    expect(dialog()?.textContent).toContain("Hazırlık durdu: Diskte yeterli yer yok.");
    await press(dialog(), "Makineyi incele");
    await press(dialog(), "Hazırlığı geri al");
    expect(dialog()?.textContent).toContain("ev makinesinden Incus'u kaldır");
  });

  test("an admin turns a host with Incus into a pool and makes a container for someone from it", async () => {
    const { api, calls } = fakeApi();
    const host = (pool: SpaceInfo["machines"][number]["pool"]): SpaceInfo => ({
      space: { id: "sp0", kind: "personal", name: "Kurucu" },
      members: MINE,
      machines: [
        {
          id: "m0",
          name: "ev",
          hostName: "10.0.0.9",
          isHubHost: false,
          kind: "host",
          state: "ready",
          stateNote: null,
          hostMachine: null,
          facts: {
            checkedAt: 1,
            cpus: 2,
            memTotal: null,
            memFree: null,
            diskTotal: null,
            diskFree: null,
            poolTotal: 12 * 1024 ** 3,
            poolFree: 11 * 1024 ** 3,
          },
          pool,
          containers: [],
          leftovers: 0,
          job: null,
          upkeep: null,
          grants: [
            {
              id: "g0",
              userId: "u0",
              username: "kurucu",
              displayName: "Kurucu",
              osUser: "apex-incus",
              claudeVersion: "2.1.337",
              checkedAt: 1,
              shared: false,
              incus: "6.0.4",
            },
          ],
        },
      ],
    });
    const base = await api.overview();
    api.setOverview({ ...base, spaces: [host(null), ...base.spaces] });
    const container = await render(api, "/machines/m0");
    expect(section(container, "Container'lar")?.textContent).toContain(
      "Container'a hazır; henüz havuzu yok.",
    );
    expect(section(container, "Kim giriyor")?.textContent).toContain("container yönetimi");
    expect(button(container, "Container aç")).toBeUndefined();
    await click(button(container, "Container havuzu yap"));
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Container yerinde 11 GB boş.");
    expect(dialog?.textContent).toContain("kimsenin çalışmadığı apex-incus kullanıcısı");
    const inputs = () => [...(dialog?.querySelectorAll("input.input") ?? [])] as HTMLInputElement[];
    expect(inputs().map((input) => input.value)).toEqual(["2", "11", "", ""]);
    expect(dialog?.textContent).toContain("Boş bırakırsan sınır yok. Makinede 2 çekirdek var.");
    await type(inputs()[2], "3");
    expect(button(dialog ?? document.body, "Kaydet")?.disabled).toBe(true);
    await type(inputs()[2], "1");
    expect(await pickOption(dialog?.querySelector(".select-trigger"), "Seçilen takımların üyeleri")).toEqual([
      "Hub'daki herkes",
      "Seçilen takımların üyeleri",
    ]);
    const box = dialog?.querySelector('[role="checkbox"]');
    expect(box?.parentElement?.textContent).toBe("Acme");
    await settleKit(() => box?.parentElement?.click());
    expect(box?.getAttribute("aria-checked")).toBe("true");
    await type(inputs()[0], "3");
    api.setOverview({
      ...base,
      spaces: [
        host({
          openTo: "teams",
          teams: [{ id: "sp2", name: "Acme" }],
          perPerson: 3,
          maxDiskGb: 11,
          maxCpus: null,
          maxMemGb: null,
          holder: "kurucu",
          manager: "apex-incus",
          blockers: [],
          active: true,
        }),
        ...base.spaces,
      ],
    });
    await click(button(dialog ?? document.body, "Kaydet"));
    await act(async () => Bun.sleep(1));
    expect(calls.at(-1)).toBe(
      'setPool {"machineId":"m0","openTo":"teams","teamIds":["sp2"],"perPerson":3,"maxDiskGb":11,"maxCpus":1,"maxMemGb":null}',
    );
    expect(section(container, "Container'lar")?.querySelector(".adm-lead")?.textContent).toBe(
      "Acme üyeleri açabilir · kişi başı 3 · container başına en çok 11 GB disk",
    );
    await click(button(container, "Container aç"));
    await act(async () => Bun.sleep(1));
    const make = document.body.querySelector('[role="dialog"]');
    expect(make?.textContent).toContain("onun hakkından sayılır");
    expect(await pickOption(make?.querySelector(".select-trigger"), "Selin")).toEqual([
      "Kurucu",
      "Selin",
      "Takım: Acme",
    ]);
    const fields = [...(make?.querySelectorAll("input.input") ?? [])] as HTMLInputElement[];
    await type(fields[0], "selin-1");
    expect(fields[1]?.value).toBe("11");
    await type(fields[1], "5");
    await click(button(make ?? document.body, "Oluştur"));
    expect(calls.at(-1)).toBe(
      'createContainer {"poolId":"m0","name":"selin-1","target":{"userId":"u3"},"diskGb":5}',
    );
  });

  test("removing access that has a working session needs the typed machine name", async () => {
    const { api, calls } = fakeApi();
    const container = await render(api, "/machines/m1");
    await settleKit(() =>
      container.querySelector<HTMLElement>('button[aria-label="ayse → dev için seçenekler"]')?.click(),
    );
    const item = [...document.body.querySelectorAll<HTMLElement>(".menu-item")].find(
      (entry) => entry.textContent === "Erişimi kaldır",
    );
    await settleKit(() => item?.click());
    const dialog = document.body.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("1 çalışan");
    const go = button(dialog ?? document.body, "Devam et");
    expect(go?.disabled).toBe(true);
    await type(dialog?.querySelector("input"), "dev box");
    expect(go?.disabled).toBe(false);
    await submit(dialog?.querySelector("form"));
    expect(calls).toContain("removeGrant g1 dev box");
    await act(async () => Bun.sleep(1));
    const notice = container.querySelector(".adm-notice[role=status]");
    expect(notice?.textContent).toContain("şu makinelerde kalmış olabilir: dev box");
    expect(notice?.textContent).toContain("authorized_keys");
    expect(notice?.textContent).toContain("Kaldırıldı: ayse → dev");
    expect(notice?.closest(".adm-scroll")).toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("dev box");
    await visit("/people");
    expect(container.querySelector(".adm-notice")).toBeNull();
  });

  test("removing a machine goes back to the list", async () => {
    const { api, calls } = fakeApi();
    const container = await render(api, "/machines/m1");
    await click(button(container, "Kaldır…"));
    await act(async () => Bun.sleep(1));
    const dialog = document.body.querySelector('[role="alertdialog"]');
    await type(dialog?.querySelector("input"), "dev box");
    await submit(dialog?.querySelector("form"));
    await act(async () => Bun.sleep(1));
    expect(calls).toContain("removeMachine m1 dev box");
    expect(container.querySelector("h1")?.textContent).toBe("Yönetim");
    expect(container.querySelector(".adm-notice")?.textContent).toContain("authorized_keys");
  });

  test("deleting a team or a person needs the typed name, says which machines go, and returns to the list", async () => {
    const { api, calls } = fakeApi();
    const container = await render(api, "/teams/sp2");
    expect(names(section(container, "Üyeler") ?? container)).toEqual(["Ayşe", "Deniz"]);
    expect(row(container, "Deniz")?.querySelector(".adm-row-sub")?.textContent).toBe("davetli");
    expect(row(container, "dev box")?.querySelector(".adm-row-sub")?.textContent).toBe("Ayşe");
    await click(button(container, "Sil…"));
    const dialog = () => document.body.querySelector('[role="alertdialog"]');
    expect(button(dialog() ?? document.body, "Devam et")?.disabled).toBe(true);
    await type(dialog()?.querySelector("input"), "Acme");
    await submit(dialog()?.querySelector("form"));
    await act(async () => Bun.sleep(1));
    expect(calls.at(-1)).toBe("deleteTeam sp2 Acme");
    expect(container.querySelector(".adm-tabs [aria-current]")?.textContent).toBe("Kişiler");
    expect(container.querySelector(".adm-notice")).toBeNull();

    const base = await api.overview();
    const box = base.spaces[1]?.machines[0];
    api.setOverview({
      ...base,
      spaces: base.spaces.map((entry) =>
        entry.space.id === "sp1" && box !== undefined
          ? {
              ...entry,
              members: [
                { userId: "u1", username: "ayse", displayName: "Ayşe", role: "owner", status: "active" },
              ],
              machines: [{ ...box, id: "m7", name: "ayse-1" }],
            }
          : entry,
      ),
    });
    await wake();
    await visit("/people/u1");
    await click(button(container, "Sil…"));
    expect(dialog()?.textContent).toContain("Şu takımlarda başka kimse yok, onlar da silinir: Acme.");
    expect(dialog()?.textContent).toContain("Şu makineler de kaldırılır: ayse-1, dev box.");
    await type(dialog()?.querySelector("input"), "ayse");
    await submit(dialog()?.querySelector("form"));
    expect(calls.at(-1)).toBe("deletePerson u1 ayse");
  });

  test("a refused removal says why in its own dialog, and a lost admin right closes the page", async () => {
    const { api } = fakeApi();
    api.deletePerson = async () => {
      throw new HubError("not_found", "no such person", false, { problem: "person_gone" });
    };
    const container = await render(api, "/people/u1");
    await click(button(container, "Sil…"));
    const dialog = () => document.body.querySelector('[role="alertdialog"]');
    await type(dialog()?.querySelector("input"), "ayse");
    await submit(dialog()?.querySelector("form"));
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
      "Bu kişi artık yok.Kişi listesine dön.",
    );
    api.overview = async () => {
      throw new HubError("forbidden", 'op "admin.overview" needs rights', false, { problem: "admin_only" });
    };
    await submit(dialog()?.querySelector("form"));
    await act(async () => Bun.sleep(5));
    expect(dialog()).toBeNull();
    expect(container.querySelector(".adm-body")?.textContent).toBe("Sen artık admin değilsin.Tekrar dene");
  });

  test("a removal shows that it runs, cannot be started twice, and does not pull the admin away from where they went", async () => {
    const { api, calls } = fakeApi();
    let finish = (): void => undefined;
    api.removeMachine = (machineId, confirm) => {
      calls.push(`removeMachine ${machineId} ${confirm ?? "-"}`);
      return new Promise((resolve) => {
        finish = () => resolve([]);
      });
    };
    const container = await render(api, "/machines/m1");
    await click(button(container, "Kaldır…"));
    await act(async () => Bun.sleep(1));
    const dialog = () => document.body.querySelector('[role="alertdialog"]');
    await type(dialog()?.querySelector("input"), "dev box");
    await submit(dialog()?.querySelector("form"));
    expect(button(dialog() ?? document.body, "Kaldırılıyor…")?.disabled).toBe(true);
    await click(button(dialog() ?? document.body, "Vazgeç"));
    expect(button(container, "Kaldır…")?.disabled).toBe(true);
    expect(section(container, "Ayarlar")?.textContent).toContain("Kaldırılıyor…");
    await visit("/people");
    await click(button(container, "Kişi ekle"));
    await act(async () => {
      finish();
      await Bun.sleep(1);
    });
    expect(container.querySelector(".adm-tabs [aria-current]")?.textContent).toBe("Kişiler");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Kişi ekle");
    expect(calls.filter((call) => call.startsWith("removeMachine"))).toHaveLength(1);
  });

  test("a slow save closes only its own dialog, and leaving the page closes the open one", async () => {
    const { api } = fakeApi();
    let finish = (): void => undefined;
    api.setPool = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const base = await api.overview();
    api.setOverview({ ...base, spaces: [hostSpace({}, "7.8"), ...base.spaces] });
    const container = await render(api, "/machines/m0");
    const dialog = () => document.body.querySelector('[role="dialog"]');
    await click(button(container, "Container havuzu yap"));
    await click(button(dialog() ?? document.body, "Kaydet"));
    await visit("/people");
    expect(dialog()).toBeNull();
    await click(button(container, "Kişi ekle"));
    await act(async () => {
      finish();
      await Bun.sleep(1);
    });
    expect(dialog()?.textContent).toContain("Kişi ekle");
  });

  test("moving between pages moves the focus too: to the title, and back to the row it came from", async () => {
    const { api } = fakeApi();
    const container = await render(api);
    row(container, "dev box")?.focus();
    await visit("/machines/m1");
    expect(document.activeElement).toBe(container.querySelector("h1"));
    await visit("");
    expect(document.activeElement).toBe(row(container, "dev box") ?? null);
  });

  test("the container dialog keeps the machine that was picked, also when its pool closes meanwhile", async () => {
    const { api } = fakeApi();
    const base = await api.overview();
    const pool = {
      openTo: "everyone" as const,
      teams: [],
      perPerson: 2,
      maxDiskGb: 40,
      maxCpus: null,
      maxMemGb: null,
      holder: "kurucu",
      manager: "apex-incus",
      blockers: [],
      active: true,
    };
    const one = hostSpace({ pool }, "7.8");
    const two = (active: boolean): SpaceInfo => ({
      ...one,
      space: { ...one.space, id: "sp9" },
      machines: one.machines.map((machine) => ({
        ...machine,
        id: "m9",
        name: "yurt",
        pool: { ...pool, active },
      })),
    });
    api.setOverview({ ...base, spaces: [one, two(true)] });
    const container = await render(api);
    await click(button(container, "Container aç"));
    await act(async () => Bun.sleep(1));
    const dialog = () => document.body.querySelector('[role="dialog"]') ?? document.body;
    expect(await pickOption(dialog().querySelector(".select-trigger"), "yurt")).toEqual(["ev", "yurt"]);
    await pickOption(dialog().querySelectorAll(".select-trigger")[1], "Selin");
    await type(dialog().querySelector("input.input"), "selin-1");
    expect(button(dialog(), "Oluştur")?.disabled).toBe(false);
    api.setOverview({ ...base, spaces: [one, two(false)] });
    await wake();
    expect(dialog().textContent).toContain("Bu havuz artık açık değil.");
    expect(button(dialog(), "Oluştur")?.disabled).toBe(true);
  });

  test("adds a person and shows the one-time link, and makes a new link later", async () => {
    const { api, calls } = fakeApi();
    const container = await render(api, "/people");
    const dialog = () => document.body.querySelector('[role="dialog"]');
    await click(button(container, "Kişi ekle"));
    await type(dialog()?.querySelector("input.input"), "mert");
    await submit(dialog()?.querySelector("form"));
    await act(async () => Bun.sleep(1));
    expect(calls.at(-1)).toBe('createPerson {"username":"mert","locale":"tr"}');
    expect(dialog()?.textContent).toContain("mert eklendi");
    expect(dialog()?.querySelector("code")?.textContent).toBe(`${location.origin}/setup#tok_new_person_link`);
    await click([...(dialog()?.querySelectorAll("button") ?? [])].at(-1));
    await visit("/people/u1");
    expect(section(container, "Ayarlar")?.textContent).toContain("Henüz parola belirlemedi.");
    await click(button(container, "Yeni bağlantı"));
    await act(async () => Bun.sleep(1));
    expect(calls.at(-1)).toBe("reset u1");
    expect(dialog()?.querySelector("code")?.textContent).toBe(`${location.origin}/setup#tok_reset_link`);
  });
});
