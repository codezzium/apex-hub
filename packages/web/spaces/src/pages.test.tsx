import { afterEach, describe, expect, test } from "bun:test";
import {
  type ErrorDetail,
  HubError,
  type MachineEdited,
  type ProbeResult,
  type SpaceDetail,
  type SpaceGrant,
  type SpaceMachine,
} from "@apex-hub/protocol";
import { createI18n, LOCALES, problemCatalog, problemText } from "@apex-hub/web-kit";
import { pickOption } from "@apex-hub/web-kit/testing";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { checkAddress, nameFor, parseAddress } from "./address";
import { InviteCard } from "./invite-card";
import { MachinesPage } from "./machines-page";
import { SPACES_PAGE_STRINGS } from "./page-strings";
import type { SpacesPort } from "./port";
import { SpaceRail } from "./rail";
import { SPACES_STRINGS } from "./strings";
import { TeamPage } from "./team-page";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("spaces", l, SPACES_STRINGS[l]);
    value.add("spaces", l, SPACES_PAGE_STRINGS[l]);
    value.add(
      "problem",
      l,
      problemCatalog({
        claude_missing: ["{machine} makinesinde {user} için Claude Code kurulu değil.", "Oraya girip kur."],
        machine_away: ["{machine} makinesine ulaşılamıyor.", "Açık olduğuna bak."],
        container_failed: ["Container kurulamadı: {detail}"],
        update_failed_text: ["claude update şunu yazıp durdu: {detail}"],
        nobody_called: ["Bu hub'da {name} adında biri yok.", "Yazılışına bak."],
        already_in_team: ["{name} zaten takımda ya da davetli."],
        probe_timeout: ["{host} cevap vermedi.", "Makine açık mı, {port} portu açık mı?"],
        probe_key_refused: ["{host}, {user} kullanıcısını içeri almıyor.", "Anahtarı ekle."],
        probe_no_host: ["Hub {host} adını bulamıyor.", "Yazılışına bak."],
        machine_key_changed: ["{machine} yeni bir anahtar gösteriyor.", "Makineler sayfasından onayla."],
        machine_refused_key: ["{machine} hub'ı {user} olarak almıyor.", "Makineler sayfasına bak."],
        invitation_gone: ["Bu davet geri alınmış.", "Yenisini iste."],
      }),
    );
  }
  return value;
})();

const machine = (id: string, name: string, grants: SpaceMachine["grants"] = []): SpaceMachine => ({
  id,
  name,
  hostName: "10.0.0.5",
  port: null,
  proxyJump: [],
  isHubHost: false,
  createdAt: 1,
  kind: "host",
  state: "ready",
  stateNote: null,
  diskGb: null,
  diskUsed: null,
  diskMax: null,
  hostMachine: null,
  facts: null,
  containers: [],
  leftovers: 0,
  pool: null,
  job: null,
  upkeep: null,
  grants,
});

function fakePort(probe: ProbeResult[], edits: Partial<MachineEdited>[] = []) {
  const calls: string[] = [];
  let made = false;
  let cloned = false;
  const result = { busy: 0, looping: 0, idle: 0, people: [], leftovers: [] };
  const port: SpacesPort = {
    list: async () => [],
    detail: async () => {
      throw new Error("not used");
    },
    createTeam: async (name) => {
      calls.push(`createTeam ${name}`);
      return { id: "t1", kind: "team", name, role: "owner", status: "active", invitedBy: null, members: 1 };
    },
    rename: async () => {
      throw new Error("not used");
    },
    deleteTeam: async (spaceId, confirm) => {
      calls.push(`deleteTeam ${spaceId} ${confirm ?? "-"}`);
      return result;
    },
    invite: async (spaceId, username) => {
      calls.push(`invite ${spaceId} ${username}`);
      return { userId: "u3", username, displayName: username, role: "member", status: "invited" };
    },
    respond: async () => null,
    leave: async (spaceId) => {
      calls.push(`leave ${spaceId}`);
      return result;
    },
    removeMember: async (spaceId, userId, confirm) => {
      calls.push(`removeMember ${spaceId} ${userId} ${confirm ?? "-"}`);
      return result;
    },
    setRole: async (spaceId, userId, role) => {
      calls.push(`setRole ${spaceId} ${userId} ${role}`);
      return { userId, username: "x", displayName: "x", role, status: "active" };
    },
    addMachine: async (spaceId, input) => {
      calls.push(`addMachine ${spaceId} ${input.name} ${input.hostName}`);
      return machine("m2", input.name);
    },
    checkMachine: async (machineId, user) => {
      calls.push(`check ${machineId} ${user}`);
      return probe.shift() ?? { state: "ok" };
    },
    pinHostKey: async (machineId, user, fingerprint) => {
      calls.push(`pin ${machineId} ${user} ${fingerprint}`);
      return { state: "ok" };
    },
    editMachine: async (machineId, { trusted = [], ...input }) => {
      calls.push(`edit ${machineId} ${JSON.stringify(input)} ${trusted.join(" ")}`.trim());
      return {
        machine: machine(machineId, input.name ?? "ev"),
        unreached: null,
        otherComputer: false,
        ...edits.shift(),
      };
    },
    removeMachine: async (machineId, confirm) => {
      calls.push(`removeMachine ${machineId} ${confirm ?? "-"}`);
      return result;
    },
    addGrant: async (input) => {
      calls.push(`addGrant ${input.machineId} ${input.userId} ${input.osUser}`);
      return {
        grant: {
          id: "g9",
          userId: input.userId,
          username: "ayse",
          displayName: "Ayşe",
          osUser: input.osUser,
          claudeVersion: "2.1.337",
          claudeUpdate: null,
          checkedAt: 1,
          shared: false,
          incus: null,
        },
        copies: { copied: 2, failed: 0 },
      };
    },
    checkGrant: async (grantId) => {
      calls.push(`checkGrant ${grantId}`);
      return {
        id: grantId,
        userId: "u1",
        username: "ayse",
        displayName: "Ayşe",
        osUser: "dev",
        claudeVersion: "2.1.400",
        claudeUpdate: null,
        checkedAt: 2,
        shared: false,
        incus: null,
      };
    },
    removeGrant: async (grantId, confirm) => {
      calls.push(`removeGrant ${grantId} ${confirm ?? "-"}`);
      return result;
    },
    preview: async () => ({ busy: 1, looping: 0, idle: 0, people: [] }),
    keys: async (grantId) => {
      calls.push(`keys ${grantId}`);
      return made
        ? [
            {
              name: "id_ed25519",
              private: true,
              type: "ED25519",
              bits: 256,
              fingerprint: "SHA256:abc",
              comment: "ayse@apex-hub ev",
              publicKey: "ssh-ed25519 AAAAmade ayse@apex-hub ev",
            },
          ]
        : [];
    },
    uploadKey: async (grantId, privateKey) => {
      calls.push(`uploadKey ${grantId} ${privateKey.length}`);
      return "id_rsa";
    },
    generateKey: async (grantId) => {
      calls.push(`generateKey ${grantId}`);
      made = true;
      return "ssh-ed25519 AAAAmade ayse@apex-hub ev";
    },
    removeKey: async (grantId, name) => {
      calls.push(`removeKey ${grantId} ${name}`);
      made = false;
    },
    github: async (grantId) => {
      calls.push(`github ${grantId}`);
      return { state: "denied", user: null, detail: "git@github.com: Permission denied (publickey)." };
    },
    clone: async (grantId, url, folder) => {
      calls.push(`clone ${grantId} ${url} ${folder ?? ""}`);
      cloned = true;
      return "repo";
    },
    clones: async (grantId) => {
      calls.push(`clones ${grantId}`);
      return cloned
        ? [{ folder: "repo", state: "done", url: "git@github.com:ayse/repo.git", last: "done." }]
        : [];
    },
    dismissClone: async (grantId, folder) => {
      calls.push(`dismissClone ${grantId} ${folder}`);
    },
    resizeContainer: async (machineId, diskGb) => {
      calls.push(`resizeContainer ${machineId} ${diskGb}`);
      return { ...machine(machineId, "box"), kind: "container", diskGb };
    },
    createContainer: async (input) => {
      calls.push(
        `createContainer ${input.poolId} ${input.name} ${JSON.stringify(input.target)} ${input.diskGb}`,
      );
      return { ...machine("m9", input.name), kind: "container", state: "creating", hostMachine: "ev" };
    },
  };
  return { port, calls };
}

async function render(node: ReactNode): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(node));
  return container;
}

const settle = () => act(async () => Bun.sleep(1));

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

const button = (scope: ParentNode, text: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === text);

const click = async (element: HTMLElement | null | undefined) => {
  await act(async () => element?.click());
  await settle();
};

const personal: SpaceDetail = {
  space: {
    id: "sp1",
    kind: "personal",
    name: "Ayşe",
    role: "owner",
    status: "active",
    invitedBy: null,
    members: 1,
  },
  canManage: true,
  publicKey: "ssh-ed25519 AAAAkey apex-hub-x-sp1",
  members: [{ userId: "u1", username: "ayse", displayName: "Ayşe", role: "owner", status: "active" }],
  machines: [],
  pools: [],
};

const team: SpaceDetail = {
  space: {
    id: "acme",
    kind: "team",
    name: "Acme",
    role: "owner",
    status: "active",
    invitedBy: null,
    members: 2,
  },
  canManage: true,
  publicKey: "ssh-ed25519 AAAAteam",
  members: [
    { userId: "u1", username: "ayse", displayName: "Ayşe", role: "owner", status: "active" },
    { userId: "u2", username: "mert", displayName: "Mert", role: "member", status: "active" },
  ],
  machines: [
    machine("m1", "lab", [
      {
        id: "g1",
        userId: "u2",
        username: "mert",
        displayName: "Mert",
        osUser: "mert",
        claudeVersion: null,
        claudeUpdate: null,
        checkedAt: 1,
        shared: false,
        incus: null,
      },
    ]),
  ].map((entry) => ({ ...entry, port: 2200, proxyJump: ["ops@jump.example.com"] })),
  pools: [],
};

describe("space pages", () => {
  test("a personal machine is added from the dialog only after its key is trusted and the connection works", async () => {
    const { port, calls } = fakePort([
      {
        state: "host_key",
        hop: "m2|10.0.0.5|22",
        hopName: "10.0.0.5",
        presented: { type: "ssh-ed25519", fingerprint: "SHA256:abc", key: "AAAA" },
      },
    ]);
    let changed = 0;
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={personal}
        meId="u1"
        onChanged={() => {
          changed += 1;
        }}
        onFailed={() => undefined}
      />,
    );
    expect(container.querySelector(".sp-empty")?.textContent).toContain(
      "SSH ile ulaşabildiğin bir Linux makinesi ekle.",
    );
    await click(button(container.querySelector(".topbar") ?? container, "Makine ekle"));
    const dialog = () => document.body.querySelector('[role="dialog"]');
    expect(dialog()?.querySelector(".copy-line code")?.textContent).toBe(
      "mkdir -p ~/.ssh && echo 'ssh-ed25519 AAAAkey apex-hub-x-sp1' >> ~/.ssh/authorized_keys && chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys",
    );
    const submit = () => button(dialog() ?? document.body, "Bağlan ve ekle");
    await type(dialog()?.querySelector("input"), "10.0.0.5");
    expect(submit()?.disabled).toBe(true);
    expect(dialog()?.textContent).toContain("Makine kullanıcısını da yaz: kullanıcı@10.0.0.5");
    await type(dialog()?.querySelector("input"), "ssh -J ops@jump.example.com ayse@10.0.0.5 -p 2222");
    expect(submit()?.disabled).toBe(false);
    await act(async () => dialog()?.querySelector("form")?.requestSubmit());
    await settle();
    expect(calls).toEqual(["addMachine sp1 10.0.0.5 10.0.0.5", "check m2 ayse"]);
    expect(dialog()?.textContent).toContain("SHA256:abc");
    expect(dialog()?.querySelector("input")).toBeNull();
    expect(dialog()?.querySelector(".copy-line code")?.textContent).toBe(
      "ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub",
    );
    await click(button(dialog() ?? document.body, "Evet, güven"));
    expect(calls.slice(2)).toEqual(["pin m2 ayse SHA256:abc", "addGrant m2 u1 ayse"]);
    expect(dialog()).toBeNull();
    expect(changed).toBeGreaterThan(0);
  });

  test("testing a machine says that it works and which Claude it found", async () => {
    const { port, calls } = fakePort([{ state: "ok" }]);
    const own = {
      ...personal,
      machines: [
        machine("m1", "ev", [
          {
            id: "g1",
            userId: "u1",
            username: "ayse",
            displayName: "Ayşe",
            osUser: "dev",
            claudeVersion: null,
            claudeUpdate: null,
            checkedAt: null,
            shared: false,
            incus: null,
          },
        ]),
      ],
    };
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={own}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    const card = container.querySelector(".sp-card");
    expect(card?.querySelector(".sp-state")?.textContent).toBe("Kontrol edilmedi");
    await click(button(card ?? container, "Bağlantıyı dene"));
    expect(calls).toEqual(["check m1 dev", "checkGrant g1"]);
    expect(card?.querySelector('[data-tone="ok"][role="status"]')?.textContent).toBe(
      "Bağlantı çalışıyor. Claude 2.1.400 hazır.",
    );
  });

  test("a machine card shows a Claude update while it runs and says why one did not finish", async () => {
    const { port } = fakePort([]);
    const grant = (id: string, claudeUpdate: SpaceGrant["claudeUpdate"]): SpaceGrant => ({
      id,
      userId: "u1",
      username: "ayse",
      displayName: "Ayşe",
      osUser: "dev",
      claudeVersion: "2.1.350",
      claudeUpdate,
      checkedAt: 1,
      shared: false,
      incus: null,
    });
    const own = {
      ...personal,
      machines: [
        machine("m1", "ev", [grant("g1", { state: "updating", to: "2.1.353", message: null })]),
        machine("m2", "iş", [
          grant("g2", {
            state: "failed",
            to: "2.1.353",
            message: "npm error EACCES",
            reason: { problem: "update_failed_text", params: { detail: "npm error EACCES" } },
          }),
        ]),
        machine("m3", "yan", [grant("g3", null)]),
      ],
    };
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={own}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    const cards = [...container.querySelectorAll(".sp-card")];
    expect(cards[0]?.querySelector(".sp-facts dd")?.textContent).toBe(
      "2.1.3502.1.353 sürümüne güncelleniyor",
    );
    expect(cards[0]?.querySelector('.sp-error[data-tone="warn"]')).toBeNull();
    expect(cards[1]?.querySelector('.sp-error[data-tone="warn"]')?.textContent).toBe(
      "Claude 2.1.353 sürümüne güncellenemedi. claude update şunu yazıp durdu: npm error EACCES",
    );
    expect(cards[2]?.querySelector(".sp-facts dd")?.textContent).toBe("2.1.350");
    expect(cards[2]?.querySelector('.sp-error[data-tone="warn"]')).toBeNull();
  });

  test("a host shows its resources and its pool, and people make their own container from the page", async () => {
    const { port, calls } = fakePort([]);
    const host: SpaceMachine = {
      ...machine("m1", "ev", [
        {
          id: "g1",
          userId: "u1",
          username: "ayse",
          displayName: "Ayşe",
          osUser: "dev",
          claudeVersion: "2.1.400",
          claudeUpdate: null,
          checkedAt: 1,
          shared: false,
          incus: "6.0.4",
        },
      ]),
      facts: {
        checkedAt: 1,
        cpus: 4,
        memTotal: 8 * 1024 ** 3,
        memFree: 2 * 1024 ** 3,
        diskTotal: 100 * 1024 ** 3,
        diskFree: 40 * 1024 ** 3,
        poolTotal: 12 * 1024 ** 3,
        poolFree: 11 * 1024 ** 3,
      },
      containers: [
        {
          id: "m7",
          name: "selin box",
          spaceName: "Selin",
          state: "ready",
          diskGb: 20,
          diskUsed: 3 * 1024 ** 3,
        },
      ],
    };
    const pooled: SpaceMachine = {
      ...host,
      pool: {
        openTo: "everyone",
        teams: [],
        perPerson: 2,
        maxDiskGb: 40,
        maxCpus: null,
        maxMemGb: null,
        holder: "ayse",
        manager: "dev",
        blockers: [],
        active: true,
      },
    };
    const choice = {
      machineId: "m1",
      name: "ev",
      maxDiskGb: 40,
      maxCpus: null,
      maxMemGb: null,
      poolFree: 11 * 1024 ** 3,
      perPerson: 2,
      left: 1,
    };
    let changed = 0;
    const page = (detail: SpaceDetail) => (
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={detail}
        meId="u1"
        onChanged={() => (changed += 1)}
        onFailed={() => undefined}
      />
    );
    const container = await render(page({ ...personal, machines: [host] }));
    const card = container.querySelector(".sp-card");
    expect(card?.textContent).toContain("4 çekirdek");
    expect(card?.textContent).toContain("8 GB içinde 2 GB");
    expect(card?.textContent).toContain("12 GB içinde 11 GB");
    expect(card?.textContent).toContain("Incus 6.0.4 bulundu");
    expect(card?.textContent).toContain("selin box → Selin");
    expect(button(container, "Container aç")).toBeUndefined();

    const blocked: SpaceMachine = {
      ...host,
      pool: {
        openTo: "everyone",
        teams: [],
        perPerson: 2,
        maxDiskGb: 40,
        maxCpus: null,
        maxMemGb: null,
        holder: "ayse",
        manager: "apex-incus",
        blockers: ["ayse (dev)"],
        active: false,
      },
    };
    await act(async () => root?.render(page({ ...personal, machines: [blocked], pools: [] })));
    expect(card?.textContent).toContain(
      "yalnız kimsenin çalışmadığı apex-incus kullanıcısı çalıştırmalı. Şunlar da çalıştırabiliyor: ayse (dev).",
    );
    await act(async () => root?.render(page({ ...personal, machines: [pooled], pools: [choice] })));
    expect(card?.textContent).toContain(
      "Container havuzu, herkes için: kişi başı en çok 2, disk en çok 40 GB.",
    );
    await click(button(container, "Container aç"));
    const dialog = document.body.querySelector(".sp-dialog");
    expect(dialog?.textContent).toContain("yalnız sana ait");
    expect(dialog?.textContent).toContain("En çok 40 GB. Container havuzunda 11 GB boş.");
    expect(dialog?.textContent).toContain("Bu havuzdan 2 hakkının 1 tanesi kaldı.");
    const inputs = () => [...(dialog?.querySelectorAll("input") ?? [])];
    expect(inputs().map((input) => input.value)).toEqual(["", "ev", "11"]);
    await type(inputs()[0], "selin-2");
    await type(inputs()[2], "41");
    expect(button(dialog ?? document.body, "Oluştur")?.disabled).toBe(true);
    await type(inputs()[2], "30");
    await click(button(dialog ?? document.body, "Oluştur"));
    expect(calls).toEqual(["checkGrant g1", 'createContainer m1 selin-2 {"spaceId":"sp1"} 30']);
    expect(changed).toBe(2);
    const making = {
      ...pooled,
      containers: [
        ...pooled.containers,
        {
          id: "m9",
          name: "selin-2",
          spaceName: "Ayşe",
          state: "creating" as const,
          diskGb: 30,
          diskUsed: null,
        },
      ],
    };
    await act(async () => root?.render(page({ ...personal, machines: [making], pools: [choice] })));
    expect(container.textContent).toContain("selin-2 kuruluyor");
    await act(async () => root?.render(page({ ...personal, machines: [pooled], pools: [choice] })));
    expect(container.textContent).not.toContain("selin-2 kuruluyor");

    await act(async () => root?.render(page({ ...personal, pools: [{ ...choice, left: 0 }] })));
    expect(container.querySelector(".sp-empty")?.textContent).toContain("Container aç");
    await click(button(container, "Container aç"));
    const full = document.body.querySelector(".sp-dialog");
    expect(full?.textContent).toContain("2 container hakkının hepsini kullandın");
    expect(button(full ?? document.body, "Oluştur")?.disabled).toBe(true);
  });

  test("a container being made shows its progress, and a failed one says why without a test button", async () => {
    const { port } = fakePort([]);
    const making: SpaceMachine = {
      ...machine("m5", "kutu"),
      hostName: null,
      kind: "container",
      state: "creating",
      hostMachine: "ev",
      diskGb: 20,
    };
    const broken: SpaceMachine = {
      ...machine("m6", "bozuk"),
      hostName: null,
      kind: "container",
      state: "failed",
      stateNote: "incus could not start the container: not enough space",
      stateReason: { problem: "container_failed", params: { detail: "not enough space" } },
      hostMachine: "ev",
    };
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={{ ...personal, machines: [making, broken] }}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    const [first, second] = [...container.querySelectorAll(".sp-card")];
    expect(first?.querySelector(".sp-state")?.textContent).toBe("Kuruluyor");
    expect(first?.textContent).toContain("container · ev üzerinde");
    expect(first?.textContent).toContain("20 GB");
    expect(button(first ?? container, "Bağlantıyı dene")).toBeUndefined();
    expect(first?.querySelector(".sp-del")).toBeNull();
    expect(second?.querySelector(".sp-state")?.textContent).toBe("Kurulamadı");
    expect(second?.textContent).toContain("not enough space");
    expect(second?.querySelector(".sp-del")).not.toBeNull();
  });

  test("a container shows how much of its disk it uses, and its size changes from a dialog", async () => {
    const { port, calls } = fakePort([]);
    const gib = 1024 ** 3;
    const box: SpaceMachine = {
      ...machine("m5", "kutu"),
      hostName: "10.200.54.10",
      kind: "container",
      hostMachine: "ev",
      diskGb: 20,
      diskUsed: 3 * gib,
      diskMax: 40,
      facts: {
        checkedAt: 1,
        cpus: 2,
        memTotal: 2 * gib,
        memFree: gib,
        diskTotal: 20 * gib,
        diskFree: 17 * gib,
        poolTotal: null,
        poolFree: null,
      },
    };
    let changed = 0;
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={{
          ...personal,
          machines: [box],
          pools: [
            {
              machineId: "m1",
              name: "ev",
              maxDiskGb: 40,
              maxCpus: null,
              maxMemGb: null,
              poolFree: 11 * gib,
              perPerson: 2,
              left: 1,
            },
          ],
        }}
        meId="u1"
        onChanged={() => (changed += 1)}
        onFailed={() => undefined}
      />,
    );
    const card = container.querySelector(".sp-card");
    expect(card?.textContent).toContain("20 GB içinde 17 GB");
    expect(card?.textContent).not.toContain("Disk sınırı");
    await click(button(card ?? container, "Disk boyutu"));
    const dialog = document.body.querySelector(".sp-dialog");
    expect(dialog?.textContent).toContain("Şu an 20 GB içinde 3 GB kullanıyor");
    expect(dialog?.textContent).toContain("5-40 GB; en az 1 GB boş yer bırakılır.");
    const input = dialog?.querySelector("input");
    expect(input?.value).toBe("20");
    await type(input, "4");
    expect(button(dialog ?? document.body, "Değiştir")?.disabled).toBe(true);
    await type(input, "30");
    await click(button(dialog ?? document.body, "Değiştir"));
    expect(calls.at(-1)).toBe("resizeContainer m5 30");
    expect(changed).toBe(1);
  });

  test("the tools on a machine make an SSH key, check GitHub and clone a repository as the person's own user", async () => {
    const { port, calls } = fakePort([]);
    const mine = {
      id: "g7",
      userId: "u1",
      username: "ayse",
      displayName: "Ayşe",
      osUser: "dev",
      claudeVersion: "2.1.353",
      claudeUpdate: null,
      checkedAt: 1,
      shared: false,
      incus: null,
    };
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={{ ...personal, machines: [machine("m3", "ev", [mine])] }}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    await click(button(container, "Araçlar"));
    await settle();
    const dialog = document.body.querySelector(".sp-tools");
    expect(dialog?.textContent).toContain("Bu makinede dev olarak çalışır.");
    expect(dialog?.textContent).toContain("Henüz SSH anahtarı yok.");
    await click(button(dialog ?? document.body, "Yeni anahtar oluştur"));
    await settle();
    expect(calls).toContain("generateKey g7");
    expect(dialog?.querySelector(".copy-line code")?.textContent).toBe(
      "ssh-ed25519 AAAAmade ayse@apex-hub ev",
    );
    expect(dialog?.textContent).toContain("id_ed25519");
    expect(button(dialog ?? document.body, "Yeni anahtar oluştur")).toBeUndefined();
    await click(dialog?.querySelector<HTMLButtonElement>('[aria-label="id_ed25519 anahtarını sil"]'));
    await settle();
    expect(calls).toContain("removeKey g7 id_ed25519");
    expect(dialog?.querySelector(".copy-line")).toBeNull();
    await click(button(dialog ?? document.body, "GitHub'ı dene"));
    expect(dialog?.textContent).toContain("GitHub bu makinenin anahtarını tanımıyor.");
    const [address] = [...(dialog?.querySelectorAll<HTMLInputElement>("input.input") ?? [])];
    await type(address, "git@github.com:ayse/repo.git");
    await click(button(dialog ?? document.body, "Klonla"));
    await settle();
    expect(calls).toContain("clone g7 git@github.com:ayse/repo.git ");
    expect(dialog?.textContent).toContain("~/repo");
    expect(dialog?.textContent).toContain("hazır");
  });

  test("a machine that cannot be reached is not kept, and the dialog says why", async () => {
    const { port, calls } = fakePort([
      {
        state: "unreachable",
        message: "timed out",
        reason: { problem: "probe_timeout", params: { host: "10.0.0.9", port: 22 } },
      },
    ]);
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={personal}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    await click(button(container.querySelector(".topbar") ?? container, "Makine ekle"));
    const dialog = document.body.querySelector('[role="dialog"]');
    await type(dialog?.querySelector("input"), "ayse@10.0.0.9");
    await act(async () => dialog?.querySelector("form")?.requestSubmit());
    await settle();
    expect(calls).toEqual(["addMachine sp1 10.0.0.9 10.0.0.9", "check m2 ayse", "removeMachine m2 -"]);
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe(
      "10.0.0.9 cevap vermedi.Makine açık mı, 22 portu açık mı?",
    );
  });

  test("localhost that does not answer is explained as the hub's own container", async () => {
    const { port } = fakePort([{ state: "unreachable", message: "connect ECONNREFUSED 127.0.0.1:22" }]);
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={personal}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    await click(button(container.querySelector(".topbar") ?? container, "Makine ekle"));
    const dialog = document.body.querySelector('[role="dialog"]');
    await type(dialog?.querySelector("input"), "ayse@localhost");
    await act(async () => dialog?.querySelector("form")?.requestSubmit());
    await settle();
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain(
      "localhost bu bilgisayar değil, hub'ın kendi container'ıdır",
    );
    expect(dialog?.textContent).not.toMatch(/\{\w+\}/);
  });

  const troubled = async (problem: ErrorDetail, probe: ProbeResult[], canManage = true) => {
    const { port, calls } = fakePort(probe);
    const grant = { ...(await port.checkGrant("g1")), checkedAt: Date.now(), problem };
    calls.length = 0;
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={{ ...team, canManage, machines: [machine("m1", "ev", [grant])] }}
        meId="u1"
        onChanged={() => calls.push("changed")}
        onFailed={() => undefined}
      />,
    );
    await settle();
    const card = container.querySelector(".sp-card") ?? container;
    return { card, calls, told: () => card.querySelector('[role="alert"]')?.textContent };
  };
  const KEY = { type: "ssh-ed25519", fingerprint: "SHA256:new", key: "AAAA" };

  test("a card whose machine shows a new key looks at once and has the button that confirms it", async () => {
    const { card, calls, told } = await troubled(
      { problem: "machine_key_changed", params: { machine: "ev", host: "ev.lan" } },
      [{ state: "host_key_changed", hop: "m1|ev|22", hopName: "ev.lan", presented: KEY }],
    );
    expect(calls).toEqual(["check m1 dev", "changed"]);
    expect(told()).toBe(
      "ev yeni bir anahtar gösteriyor.Makineyi yeniden kurduysan aşağıdaki düğmeye bas. Kurmadıysan devam etme.Şu anki anahtarı: ssh-ed25519 SHA256:new",
    );
    const confirm = button(card, "Yeniden kurdum, yeni anahtara güven");
    expect(confirm?.disabled).toBe(false);
    await click(confirm);
    expect(calls).toContain("pin m1 dev SHA256:new");
  });

  test("a second new key on an open page is looked at again and can be confirmed", async () => {
    const { port, calls } = fakePort([
      { state: "host_key_changed", hop: "m1|ev|22", hopName: "ev.lan", presented: KEY },
      {
        state: "host_key_changed",
        hop: "m1|ev|22",
        hopName: "ev.lan",
        presented: { ...KEY, fingerprint: "SHA256:third" },
      },
    ]);
    const fine = { ...(await port.checkGrant("g1")), checkedAt: Date.now() };
    const page = (problem?: ErrorDetail) => (
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={{
          ...personal,
          machines: [machine("m1", "ev", [problem === undefined ? fine : { ...fine, problem }])],
        }}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />
    );
    const show = async (problem?: ErrorDetail) => {
      await act(async () => root?.render(page(problem)));
      await settle();
    };
    const changed = { problem: "machine_key_changed", params: { machine: "ev", host: "ev.lan" } };
    const container = await render(page(changed));
    await settle();
    await click(button(container, "Yeniden kurdum, yeni anahtara güven"));
    expect(calls).toContain("pin m1 dev SHA256:new");
    await show();
    expect(button(container, "Bağlantıyı dene")?.disabled).toBe(false);
    await show({ problem: "machine_away", params: { machine: "ev" } });
    await show(changed);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("SHA256:third");
    await click(button(container, "Yeniden kurdum, yeni anahtara güven"));
    expect(calls).toContain("pin m1 dev SHA256:third");
  });

  test("a key that changed again before it was confirmed is shown and can be confirmed", async () => {
    const seen = (fingerprint: string): ProbeResult => ({
      state: "host_key_changed",
      hop: "m1|ev|22",
      hopName: "ev.lan",
      presented: { ...KEY, fingerprint },
    });
    const { port, calls } = fakePort([seen("SHA256:new"), seen("SHA256:third")]);
    const failures: string[] = [];
    let first = true;
    const changing: SpacesPort = {
      ...port,
      pinHostKey: async (machineId, user, fingerprint) => {
        if (first) {
          first = false;
          throw new HubError("conflict", "changed again", undefined, { problem: "key_changed_again" });
        }
        return port.pinHostKey(machineId, user, fingerprint);
      },
    };
    const fine = { ...(await port.checkGrant("g1")), checkedAt: Date.now() };
    const problem = { problem: "machine_key_changed", params: { machine: "ev", host: "ev.lan" } };
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={changing}
        detail={{ ...personal, machines: [machine("m1", "ev", [{ ...fine, problem }])] }}
        meId="u1"
        onChanged={() => undefined}
        onFailed={(what) => failures.push(what)}
      />,
    );
    await settle();
    await click(button(container, "Yeniden kurdum, yeni anahtara güven"));
    await settle();
    expect(failures).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("SHA256:third");
    await click(button(container, "Yeniden kurdum, yeni anahtara güven"));
    expect(calls).toContain("pin m1 dev SHA256:third");
  });

  test("until the new key is known, the connection can be tested by hand", async () => {
    const { port } = fakePort([]);
    const grant = {
      ...(await port.checkGrant("g1")),
      checkedAt: Date.now(),
      problem: { problem: "machine_key_changed", params: { machine: "ev", host: "ev.lan" } },
    };
    let answer: ((result: ProbeResult) => void) | null = null;
    let fail: ((error: Error) => void) | null = null;
    const slow: SpacesPort = {
      ...port,
      checkMachine: () =>
        new Promise((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }),
    };
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={slow}
        detail={{ ...personal, machines: [machine("m1", "ev", [grant])] }}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    await settle();
    const tryButton = () => button(container, "Bağlantıyı dene");
    const told = () => container.querySelector('[role="alert"]')?.textContent;
    expect(tryButton()?.disabled).toBe(false);
    await act(async () => fail?.(new Error("lost")));
    await settle();
    expect(tryButton()?.disabled).toBe(false);
    const before = told();
    expect(before).toStartWith("ev yeni bir anahtar gösteriyor.");
    await click(tryButton());
    expect(tryButton()?.disabled).toBe(true);
    expect(told()).toBe(before);
    await act(async () => Bun.sleep(700));
    expect(told()).toBe(before);
    await act(async () =>
      answer?.({ state: "host_key_changed", hop: "m1|ev|22", hopName: "ev.lan", presented: KEY }),
    );
    await settle();
    expect(button(container, "Yeniden kurdum, yeni anahtara güven")?.disabled).toBe(false);
    expect(told()).toContain("SHA256:new");
  });

  test("a card that cannot be put right by a member names the people who can", async () => {
    const changed = { problem: "machine_key_changed", params: { machine: "ev", host: "ev.lan" } };
    const { card, calls, told } = await troubled(changed, [], false);
    expect(calls).toEqual([]);
    expect(told()).toBe(
      "ev yeni bir anahtar gösteriyor.Şunlara sor: Ayşe. Bunu bu sayfadan onlar düzeltebilir.",
    );
    expect(button(card, "Yeniden kurdum, yeni anahtara güven")).toBeUndefined();
  });

  test("a refused key says on the card itself where to run the line below", async () => {
    const { card, told } = await troubled(
      { problem: "machine_refused_key", params: { machine: "ev", host: "ev.lan", user: "dev" } },
      [],
    );
    expect(told()).toStartWith(
      "ev hub'ı dev olarak almıyor.Oraya dev olarak girip bu satırı çalıştır.mkdir -p ~/.ssh",
    );
    expect(card.querySelector(".copy-line code")?.textContent).toContain("ssh-ed25519 AAAAteam");
  });

  test("a name that no longer resolves gets the words of a machine that is already there", async () => {
    const { told } = await troubled({ problem: "probe_no_host", params: { host: "ev.lan", port: 22 } }, []);
    expect(told()).toBe(
      "Hub şu an ev.lan adını bulamıyor.Makine açık mı? Adresi değiştiyse bu karttaki kalemle yenisini yaz.",
    );
  });

  test("the trust question stays until the machine is really added, and the card comes with its first check", async () => {
    const asks: ProbeResult = { state: "host_key", hop: "m2|ev|22", hopName: "ev.lan", presented: KEY };
    const { port } = fakePort([asks]);
    let add: () => void = () => undefined;
    const slow: SpacesPort = {
      ...port,
      addGrant: async (input) => {
        await new Promise<void>((done) => {
          add = done;
        });
        return port.addGrant(input);
      },
    };
    const page = (machines: readonly SpaceMachine[]) => (
      <MachinesPage
        i18n={i18n}
        port={slow}
        detail={{ ...personal, machines: [...machines] }}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />
    );
    const container = await render(page([]));
    await click(button(container.querySelector(".topbar") ?? container, "Makine ekle"));
    const dialog = () => document.body.querySelector('[role="dialog"]');
    await type(dialog()?.querySelector("input"), "ayse@ev.lan");
    await act(async () => dialog()?.querySelector("form")?.requestSubmit());
    await settle();
    await click(button(dialog() ?? document.body, "Evet, güven"));
    expect(dialog()?.querySelector(".sp-trust")).not.toBeNull();
    expect(dialog()?.querySelector("form.sp-add")).toBeNull();
    await act(async () => root?.render(page([machine("m2", "ev")])));
    expect(container.querySelector(".sp-card")).toBeNull();
    await act(async () => add());
    await settle();
    expect(dialog()).toBeNull();
    expect(container.querySelector(".sp-card")).toBeNull();
    const checked = { ...(await port.checkGrant("g9")), checkedAt: Date.now() };
    await act(async () => root?.render(page([machine("m2", "ev", [checked])])));
    expect(container.querySelector(".sp-state")?.textContent).toBe("Hazır");
  });

  test("an old copy of the page shows no state until the fresh one is there", async () => {
    const { port } = fakePort([]);
    const grant = { ...(await port.checkGrant("g1")), checkedAt: Date.now() };
    const page = (stale: boolean, at = grant) => (
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={{ ...personal, machines: [machine("m1", "ev", [at])] }}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
        stale={stale}
      />
    );
    const container = await render(page(true));
    const unsure = () => container.querySelector<HTMLElement>(".sp-card")?.dataset.unsure;
    expect(unsure()).toBe("true");
    await act(async () => root?.render(page(false)));
    expect(unsure()).toBeUndefined();
    await act(async () => root?.render(page(true)));
    expect(unsure()).toBeUndefined();
  });

  test("an invitation that was taken back is told although its card is gone", async () => {
    const { port } = fakePort([]);
    const told: string[] = [];
    const gone: SpacesPort = {
      ...port,
      respond: async () => {
        throw new HubError("not_found", "no such invitation", false, { problem: "invitation_gone" });
      },
    };
    const container = await render(
      <InviteCard
        i18n={i18n}
        port={gone}
        space={{ ...team.space, status: "invited" }}
        onAnswered={() => undefined}
        onFailed={(what, error) => told.push(`${what} ${problemText(i18n, error).why}`)}
      />,
    );
    await click(button(container, "Kabul et"));
    expect(container.querySelector('[role="alert"]')?.textContent).toStartWith("Bu davet geri alınmış.");
    expect(told).toEqual([]);
    await act(async () => root?.render(null));
    expect(told).toEqual(["Acme takımına katılamadın. Bu davet geri alınmış."]);
  });

  test("a wrong port says so beside its field and above the closed button", async () => {
    const { port } = fakePort([]);
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={personal}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    await click(button(container.querySelector(".topbar") ?? container, "Makine ekle"));
    const dialog = document.body.querySelector('[role="dialog"]');
    await type(dialog?.querySelector("input"), "ayse@ev.lan");
    await type(dialog?.querySelector('input[inputmode="numeric"]'), "22a");
    const why = "Port 1 ile 65535 arasında bir sayı olmalı.";
    expect(dialog?.querySelector('.field small[data-tone="bad"]')?.textContent).toBe(why);
    expect(dialog?.querySelector(".sp-foot .answer-line")?.textContent).toBe(why);
    expect(button(dialog ?? document.body, "Bağlan ve ekle")?.disabled).toBe(true);
  });

  test("a team card shows who may use it, gives access from a dialog and asks for the typed name before stopping work", async () => {
    const { port, calls } = fakePort([]);
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={team}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    const card = container.querySelector(".sp-card");
    expect(card?.querySelector(".sp-card-name")?.textContent).toBe("lab");
    expect(card?.querySelector(".sp-addr")?.textContent).toBe("mert@10.0.0.5:2200");
    expect(card?.querySelector(".sp-via")?.textContent).toBe("ops@jump.example.com üzerinden");
    expect(card?.querySelector(".sp-state")?.textContent).toBe("Kontrol edildi");
    expect(card?.querySelector(".sp-chip")?.textContent).toBe("Mert mert");
    await click(button(card ?? container, "Erişim ver"));
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.querySelector(".select-trigger")?.textContent).toContain("Ayşe");
    expect(await pickOption(dialog?.querySelector(".select-trigger"), "Mert")).toEqual(["Ayşe", "Mert"]);
    await type(dialog?.querySelector("input.input"), "mert");
    expect(dialog?.textContent).toContain("Bu kişinin bu makinede zaten mert erişimi var.");
    expect(button(dialog ?? document.body, "Erişim ver")?.disabled).toBe(true);
    await type(dialog?.querySelector("input.input"), "ci");
    await act(async () => dialog?.querySelector("form")?.requestSubmit());
    await settle();
    expect(calls.at(-1)).toBe("addGrant m1 u2 ci");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    await click(card?.querySelector<HTMLButtonElement>(".sp-chip-x"));
    const confirm = document.body.querySelector('[role="dialog"]');
    const go = button(confirm ?? document.body, "Kaldır");
    expect(go?.disabled).toBe(true);
    await type(confirm?.querySelector("input"), "mert → mert");
    expect(go?.disabled).toBe(false);
    await act(async () => confirm?.querySelector("form")?.requestSubmit());
    await settle();
    expect(calls.at(-1)).toBe("removeGrant g1 mert → mert");
  });

  const openEdit = async (detail: SpaceDetail, edits: Partial<MachineEdited>[] = []) => {
    const { port, calls } = fakePort([], edits);
    let changed = 0;
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={detail}
        meId="u1"
        onChanged={() => {
          changed += 1;
        }}
        onFailed={() => undefined}
      />,
    );
    const pencil = container.querySelector<HTMLElement>('button[aria-label$="makinesini düzenle"]');
    await click(pencil);
    const dialog = () => document.body.querySelector('[role="dialog"]');
    const inputs = () => [...(dialog()?.querySelectorAll("input") ?? [])];
    const save = () => button(dialog() ?? document.body, "Kaydet");
    const submit = async () => {
      await act(async () => dialog()?.querySelector("form")?.requestSubmit());
      await settle();
    };
    return { calls, pencil, dialog, inputs, save, submit, changes: () => changed };
  };

  test("a machine gets a new name from its card, and only the name is sent", async () => {
    const { calls, dialog, inputs, save, submit, changes } = await openEdit(team);
    expect(inputs().map((input) => input.value)).toEqual(["lab", "10.0.0.5", "2200", "ops@jump.example.com"]);
    expect(save()?.disabled).toBe(true);
    await type(inputs()[0], "  ");
    expect(dialog()?.textContent).toContain("Bir ad yaz.");
    expect(save()?.disabled).toBe(true);
    await type(inputs()[0], " Ev bilgisayarı ");
    expect(save()?.disabled).toBe(false);
    await submit();
    expect(calls).toEqual(['edit m1 {"name":"Ev bilgisayarı"}']);
    expect([dialog(), changes()]).toEqual([null, 1]);
  });

  test("a new address asks before another computer is used, and the access is checked after it", async () => {
    const presented = { type: "ssh-ed25519", fingerprint: "SHA256:other", key: "AAAA" };
    const { calls, dialog, inputs, save, submit } = await openEdit(team, [
      {
        unreached: { state: "host_key", hop: "10.0.0.9:22", hopName: "10.0.0.9", presented },
        otherComputer: true,
      },
    ]);
    await type(inputs()[1], "root@10.0.0.9");
    expect(dialog()?.textContent).toContain("Makine kullanıcısı mert olarak kalır. Yalnız adresi yaz.");
    expect(save()?.disabled).toBe(true);
    await type(inputs()[1], "mert@10.0.0.9");
    await type(inputs()[2], "");
    await type(inputs()[3], "");
    await submit();
    const sent = 'edit m1 {"address":{"user":"mert","hostName":"10.0.0.9","proxyJump":[]}}';
    expect(calls).toEqual([sent]);
    expect(dialog()?.textContent).toContain("10.0.0.9, lab adıyla kullandığın bilgisayar değil.");
    expect(dialog()?.textContent).toContain("SHA256:other");
    await click(button(dialog() ?? document.body, "Bu bilgisayarı kullan"));
    expect(calls).toEqual([sent, `${sent} SHA256:other`, "checkGrant g1"]);
    expect(dialog()).toBeNull();
  });

  test("a pasted ssh line fills the fields, and an address that does not answer keeps the dialog open", async () => {
    const { calls, dialog, inputs, submit, changes } = await openEdit(team, [
      {
        unreached: {
          state: "unreachable",
          message: "timed out",
          reason: { problem: "probe_timeout", params: { host: "10.0.0.7", port: 23 } },
        },
      },
    ]);
    const pasted = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(pasted, { clipboardData: { getData: () => "ssh -J a@b.example.com mert@10.0.0.7 -p 23" } });
    await act(async () => inputs()[1]?.dispatchEvent(pasted));
    expect(inputs().map((input) => input.value)).toEqual(["lab", "10.0.0.7", "23", "a@b.example.com"]);
    await submit();
    expect(calls).toHaveLength(1);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
      "10.0.0.7 cevap vermedi.Makine açık mı, 23 portu açık mı? Hiçbir şey değişmedi.",
    );
    expect(inputs()[1]?.value).toBe("10.0.0.7");
    expect(changes()).toBe(0);
  });

  test("a container only gets a name, and a member sees no pencil", async () => {
    const boxed = team.machines.map((entry) => ({ ...entry, kind: "container" as const }));
    const { inputs } = await openEdit({ ...team, machines: boxed });
    expect(inputs().map((input) => input.value)).toEqual(["lab"]);
    act(() => root?.unmount());
    expect((await openEdit({ ...team, canManage: false })).pencil).toBeNull();
  });

  test("an SSH address is read as user@host, with a pasted ssh -J command or a port after a colon", () => {
    expect(parseAddress("dev@10.0.0.6", "ops@jump.example.com")).toEqual({
      user: "dev",
      host: "10.0.0.6",
      jumps: ["ops@jump.example.com"],
    });
    expect(parseAddress("ssh -J a@b,c@d dev@box.lan -p 2200")).toEqual({
      user: "dev",
      host: "box.lan",
      port: 2200,
      jumps: ["a@b", "c@d"],
    });
    expect(parseAddress("dev@box:2222")).toEqual({ user: "dev", host: "box", port: 2222, jumps: [] });
    expect(parseAddress("dev@box", "", "22")).toEqual({ user: "dev", host: "box", port: 22, jumps: [] });
    for (const bad of [
      "box",
      "Dev@box",
      "dev@box -o ProxyCommand=x",
      "dev@box extra",
      "dev@bad host",
      "dev@box:99999",
    ]) {
      expect({ bad, parsed: parseAddress(bad) }).toEqual({ bad, parsed: null });
    }
  });

  test("each part of an address says what is wrong with it", () => {
    const trouble = (...input: Parameters<typeof checkAddress>) => {
      const found = checkAddress(...input).trouble;
      return found === null ? null : `${found.field}: ${found.key} ${found.name}`.trim();
    };
    expect(trouble("")).toBeNull();
    expect(trouble("ssh oldbox")).toBe("address: alias oldbox");
    expect(trouble("192.168.1.20")).toBe("address: noUser 192.168.1.20");
    expect(trouble("Dev@atolye.ev")).toBe("address: user Dev");
    expect(trouble("dev@ev_1")).toBe("address: host ev_1");
    expect(trouble("dev@box -o ProxyCommand=x")).toBe("address: words -o");
    expect(trouble("dev@box", "", "22a")).toBe("port: port");
    expect(trouble("dev@box:99999")).toBe("address: port");
    expect(trouble("dev@box", "kapi.ev")).toBe("jump: jumpUser");
    expect(trouble("dev@box", "kapi@kapi.ev dev")).toBe("jump: jumpWords");
    expect(trouble("dev@box", "a@b, c@d:22")).toBeNull();
    expect(parseAddress("ssh -i ~/.ssh/id_rsa dev@atolye.ev")).toEqual({
      user: "dev",
      host: "atolye.ev",
      jumps: [],
    });
    expect(parseAddress("ssh -l dev atolye.ev -p 2222")?.port).toBe(2222);
    expect(parseAddress("dev@fe80::1")?.host).toBe("[fe80::1]");
    expect([nameFor("[::1]"), nameFor("atolye.ev"), nameFor("[fe80::1]")]).toEqual([
      "1",
      "atolye.ev",
      "fe80--1",
    ]);
  });

  test("a machine without Claude says so right after it was added and on its card, with the line to run", async () => {
    const { port } = fakePort([]);
    const missing = { problem: "claude_missing", params: { machine: "ev", user: "dev" } };
    const without = async (grantId: string): Promise<SpaceGrant> => ({
      ...(await port.checkGrant(grantId)),
      claudeVersion: null,
      problem: missing,
    });
    let installed = false;
    const lacking: SpacesPort = {
      ...port,
      addGrant: async (input) => {
        const made = await port.addGrant(input);
        return { ...made, grant: await without(made.grant.id) };
      },
      checkGrant: (grantId) => (installed ? port.checkGrant(grantId) : without(grantId)),
    };
    const page = (detail: SpaceDetail) => (
      <MachinesPage
        i18n={i18n}
        port={lacking}
        detail={detail}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />
    );
    const container = await render(page(personal));
    await click(container.querySelector<HTMLButtonElement>(".sp-empty .btn-primary"));
    const dialog = () => document.body.querySelector('[role="dialog"]');
    await type(dialog()?.querySelector("input"), "dev@ev.lan");
    await act(async () => dialog()?.querySelector("form")?.requestSubmit());
    await settle();
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Makine eklendi");
    expect(dialog()?.querySelector('[role="alert"] p')?.textContent).toBe(
      "ev makinesinde dev için Claude Code kurulu değil.",
    );
    expect(dialog()?.querySelector(".copy-line code")?.textContent).toBe(
      "curl -fsSL https://claude.ai/install.sh | bash",
    );
    installed = true;
    await click(button(dialog() ?? document.body, "Tekrar dene"));
    expect(dialog()).toBeNull();

    installed = false;
    const grant = { ...(await without("g1")), checkedAt: Date.now() };
    await act(async () => root?.render(page({ ...personal, machines: [machine("m1", "ev", [grant])] })));
    const card = container.querySelector(".sp-card");
    expect(card?.querySelector(".sp-state")?.textContent).toBe("Claude yok");
    await click(button(card ?? container, "Bağlantıyı dene"));
    expect(card?.querySelector(".sp-state")?.textContent).toBe("Claude yok");
    expect(card?.querySelector(".copy-line")).not.toBeNull();
  });

  test("a changed key can be trusted after a new install, and an old check is not called ready", async () => {
    const { port, calls } = fakePort([
      {
        state: "host_key_changed",
        hop: "m1|ev|22",
        hopName: "ev.lan",
        presented: { type: "ssh-ed25519", fingerprint: "SHA256:new", key: "AAAA" },
      },
    ]);
    const grant = { ...(await port.checkGrant("g1")), checkedAt: Date.now() - 2 * 60 * 60_000 };
    calls.length = 0;
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={port}
        detail={{ ...personal, machines: [machine("m1", "ev", [grant])] }}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    const card = container.querySelector(".sp-card");
    expect(card?.querySelector(".sp-state")?.textContent).toBe("Son kontrolde hazırdı");
    expect(calls).toEqual(["checkGrant g1"]);
    await click(button(card ?? container, "Bağlantıyı dene"));
    expect(card?.querySelector(".sp-state")?.textContent).toBe("Anahtarı değişti");
    expect(card?.querySelector('[role="alert"]')?.textContent).toBe(
      "ev yeni bir anahtar gösteriyor.Makineyi yeniden kurduysan aşağıdaki düğmeye bas. Kurmadıysan devam etme.Şu anki anahtarı: ssh-ed25519 SHA256:new",
    );
    await click(button(card ?? container, "Yeniden kurdum, yeni anahtara güven"));
    expect(calls).toContain("pin m1 dev SHA256:new");
    expect(card?.querySelector('[role="alert"]')).toBeNull();
  });

  test("the tools of a machine that is away say why and offer to try again", async () => {
    const { port } = fakePort([]);
    let away = true;
    const flaky: SpacesPort = {
      ...port,
      keys: async (grantId) => {
        if (away) {
          throw new HubError("machine_offline", "cannot reach it", true, {
            problem: "machine_away",
            params: { machine: "ev" },
          });
        }
        return port.keys(grantId);
      },
    };
    const container = await render(
      <MachinesPage
        i18n={i18n}
        port={flaky}
        detail={{ ...personal, machines: [machine("m1", "ev", [await port.checkGrant("g1")])] }}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
      />,
    );
    await click(button(container, "Araçlar"));
    const dialog = document.body.querySelector(".sp-tools") ?? document.body;
    expect(dialog.querySelector('[role="alert"] p')?.textContent).toBe("ev makinesine ulaşılamıyor.");
    expect(dialog.querySelector(".problem-next")?.textContent).toBe(
      "Bu pencereyi kapat, karttaki düğmeye bas.",
    );
    away = false;
    await click(button(dialog, "Tekrar dene"));
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    expect(button(dialog, "Anahtar yükle")?.disabled).toBe(false);
  });

  test("the tools of a machine with a new key send a member to the people who can confirm it", async () => {
    const problem = { problem: "machine_key_changed", params: { machine: "ev", host: "ev.lan" } };
    const nextIn = async (canManage: boolean) => {
      const { port } = fakePort([
        { state: "host_key_changed", hop: "m1|ev|22", hopName: "ev.lan", presented: KEY },
      ]);
      const grant = { ...(await port.checkGrant("g1")), checkedAt: Date.now(), problem };
      const container = await render(
        <MachinesPage
          i18n={i18n}
          port={{ ...port, keys: () => Promise.reject(new HubError("machine_offline", "x", true, problem)) }}
          detail={{ ...team, canManage, machines: [machine("m1", "ev", [grant])] }}
          meId="u1"
          onChanged={() => undefined}
          onFailed={() => undefined}
        />,
      );
      await click(button(container, "Araçlar"));
      const next = document.body.querySelector(".sp-tools .problem-next")?.textContent;
      act(() => root?.unmount());
      root = null;
      return next;
    };
    expect(await nextIn(true)).toBe("Bu pencereyi kapat, karttaki düğmeye bas.");
    expect(await nextIn(false)).toBe("Şunlara sor: Ayşe. Bunu bu sayfadan onlar düzeltebilir.");
  });

  test("the team page invites, changes roles and deletes only with the typed name", async () => {
    const { port, calls } = fakePort([]);
    let left = 0;
    const container = await render(
      <TeamPage
        i18n={i18n}
        port={port}
        detail={team}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
        onLeft={() => {
          left += 1;
        }}
      />,
    );
    expect(button(container, "Takımdan ayrıl")?.disabled).toBe(true);
    await pickOption(container.querySelector('[aria-label="mert rolü"]'), "Yönetici");
    expect(calls.at(-1)).toBe("setRole acme u2 admin");
    const invite = [...container.querySelectorAll(".sp-form")].find(
      (form) => form.querySelector("h3")?.textContent === "Kişi davet et",
    );
    await type(invite?.querySelector("input"), "deniz");
    await act(async () => (invite instanceof HTMLFormElement ? invite.requestSubmit() : undefined));
    await settle();
    expect(calls.at(-1)).toBe("invite acme deniz");
    expect(invite?.textContent).toContain("deniz davet edildi.");

    await click(button(container, "Takımı sil"));
    const dialog = document.body.querySelector('[role="dialog"]');
    await type(dialog?.querySelector("input"), "Acme");
    await act(async () => dialog?.querySelector("form")?.requestSubmit());
    await settle();
    expect(calls.at(-1)).toBe("deleteTeam acme Acme");
    expect(left).toBe(1);
  });

  test("a failed invite keeps its message while the next try runs, and typing clears it", async () => {
    const { port } = fakePort([]);
    let fail: (error: unknown) => void = () => undefined;
    const slow: SpacesPort = {
      ...port,
      invite: () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    };
    const container = await render(
      <TeamPage
        i18n={i18n}
        port={slow}
        detail={team}
        meId="u1"
        onChanged={() => undefined}
        onFailed={() => undefined}
        onLeft={() => undefined}
      />,
    );
    const invite = [...container.querySelectorAll(".sp-form")].find(
      (form) => form.querySelector("h3")?.textContent === "Kişi davet et",
    );
    const send = async () => {
      await act(async () => (invite instanceof HTMLFormElement ? invite.requestSubmit() : undefined));
    };
    await type(invite?.querySelector("input"), "testst");
    await send();
    await act(async () =>
      fail(
        new HubError("not_found", "no person with this name", false, {
          problem: "nobody_called",
          params: { name: "testst" },
        }),
      ),
    );
    await settle();
    const note = () => invite?.querySelector('[role="alert"]')?.textContent;
    expect(note()).toBe("Bu hub'da testst adında biri yok.Yazılışına bak.");
    await send();
    expect(note()).toBe("Bu hub'da testst adında biri yok.Yazılışına bak.");
    await act(async () =>
      fail(
        new HubError("conflict", "already", false, {
          problem: "already_in_team",
          params: { name: "testst" },
        }),
      ),
    );
    await settle();
    expect(note()).toBe("testst zaten takımda ya da davetli.");
    await type(invite?.querySelector("input"), "deniz");
    expect(note()).toBeUndefined();
  });

  test("the rail marks the current space and creates a team from its dialog", async () => {
    const { port, calls } = fakePort([]);
    const picked: string[] = [];
    const container = await render(
      <SpaceRail
        i18n={i18n}
        spaces={[personal.space, team.space]}
        currentId="acme"
        onSelect={(id) => picked.push(id)}
        onCreate={(name) => port.createTeam(name)}
      />,
    );
    const items = [...container.querySelectorAll<HTMLButtonElement>(".sp-rail-item")];
    expect(items.map((item) => [item.textContent, item.getAttribute("aria-current")])).toEqual([
      ["A", null],
      ["A", "true"],
      ["", null],
    ]);
    await click(items[0]);
    expect(picked).toEqual(["sp1"]);
    await click(items[2]);
    const dialog = document.body.querySelector('[role="dialog"]');
    await type(dialog?.querySelector("input"), "  Ev Lab ");
    await act(async () => dialog?.querySelector("form")?.requestSubmit());
    await settle();
    expect(calls).toEqual(["createTeam Ev Lab"]);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });
});
