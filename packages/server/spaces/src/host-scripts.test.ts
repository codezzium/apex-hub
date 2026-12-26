import { describe, expect, test } from "bun:test";
import { INCUS_MANAGER } from "@apex-hub/protocol";
import { SAVE_FOR_BOOT } from "./containers";
import { exitReason } from "./failures";
import {
  checkResult,
  DETECT_SCRIPT,
  hostFailure,
  lostMembers,
  MEMBERS_SCRIPT,
  type Member,
  POLL_SCRIPT,
  parseDetect,
  parseMembers,
  parsePoll,
  parseSelfTest,
  parseUpkeep,
  pollExit,
  ROOT_SCRIPTS,
  SELFTEST_SCRIPT,
  START_SCRIPT,
  STORAGE_POOL,
  UPKEEP_SCRIPT,
  waitingKernel,
  ZABBLY_FINGERPRINT,
} from "./host-scripts";

const HUB = "f9eba180efcf19c3";
const KEY = "ssh-ed25519 AAAAkey hub";

const DETECTED = {
  system: "Debian GNU/Linux 13 (trixie)",
  os: "debian 13",
  arch: "amd64",
  kernel: "6.12.0-amd64",
  init: "systemd",
  cgroup: "cgroup2fs",
  container: "none",
  proxmox: "no",
  lxd: "no",
  incus: "",
  byhub: "no",
  docker: "no",
  firewall: "",
  free: String(20 * 1024 ** 3),
  user: "no",
  admins: "",
  root: "no",
  sudo: "yes",
  internet: "yes",
  running: "",
  manifest: "",
};

const PREPARED = {
  incus: "1:7.8-debian13-202612181624",
  byhub: "yes",
  user: "yes",
  admins: "apex-incus,olduser",
  manifest:
    "dir /var/lib/incus,begin incus,file /etc/apt/keyrings/zabbly.asc,incus,hold,pool apex-hub,profile root,user apex-incus,docker",
};

const UPKEEP = {
  running: "6.12.121+deb13-amd64",
  kernels: "6.12.121+deb13-amd64",
  reboot: "no",
  auto: "installed,,1,enabled",
  installed: "1:7.7-debian13-202612061644",
  byhub: "yes",
  held: "yes",
  newest: "1:7.8-debian13-202612181624",
  newer: "yes",
  end: "1",
};

const lines = (values: Record<string, string>): string =>
  `noise\napex\n${Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n")}\n`;

const detect = (patch: Partial<typeof DETECTED> = {}): string => lines({ ...DETECTED, ...patch });
const upkeep = (patch: Partial<typeof UPKEEP> = {}) => parseUpkeep(lines({ ...UPKEEP, ...patch }), 5);

const check = (input: {
  task: "prepare" | "update" | "undo";
  detected?: Partial<typeof DETECTED>;
  upkeep?: Partial<typeof UPKEEP> | null;
  way?: "root" | "sudo" | "manual";
}) =>
  checkResult({
    task: input.task,
    way: input.way ?? "sudo",
    access: "ok",
    detected: parseDetect(detect(input.detected)),
    upkeep: input.upkeep === null || input.upkeep === undefined ? null : upkeep(input.upkeep),
    hubId: HUB,
    publicKey: KEY,
    containers: ["box"],
  });

const EVERY_SCRIPT = {
  ...ROOT_SCRIPTS,
  start: START_SCRIPT,
  poll: POLL_SCRIPT,
  detect: DETECT_SCRIPT,
  upkeep: UPKEEP_SCRIPT,
  members: MEMBERS_SCRIPT,
  selftest: SELFTEST_SCRIPT,
};

describe("host scripts", () => {
  test("no Incus or package call can wait on the SSH channel's or the terminal's input", () => {
    for (const [name, script] of Object.entries(EVERY_SCRIPT)) {
      const calls = script.split("\n").filter((line) => {
        const bare = line
          .replace(/command -v [\w-]+/g, "")
          .replace(/grep -qxF incus/g, "")
          .replace(/\bnoted? (?:"[^"]*"|\S+)/g, "")
          .replace(/\bstop \d+ "[^"]*"/g, "");
        return (
          /(^|[\s($])(incus|apt-get|apt-mark|curl|gpg|useradd|userdel|systemd-run) /.test(bare) &&
          !bare.includes("apt_ ") &&
          !/^(held=|step )/.test(bare.trim())
        );
      });
      for (const line of calls) {
        const guarded =
          line.includes("</dev/null") || line.includes("apt-mark showhold") || /^\s*useradd -m/.test(line);
        expect({ name, line, guarded }).toEqual({ name, line, guarded: true });
      }
    }
  });

  test("every script is plain POSIX shell with Unix line ends and survives a paste into a root shell", async () => {
    const sh = Bun.which("sh");
    for (const [name, script] of Object.entries(EVERY_SCRIPT)) {
      expect({ name, bad: script.includes("\r") || script.includes("APEX_HUB_EOF") }).toEqual({
        name,
        bad: false,
      });
      if (sh !== null) {
        const child = Bun.spawn([sh, "-n"], { stdin: new Blob([script]), stdout: "pipe", stderr: "pipe" });
        expect({ name, code: await child.exited, err: await new Response(child.stderr).text() }).toEqual({
          name,
          code: 0,
          err: "",
        });
      }
    }
  });

  test("every way a script can stop has words for it", () => {
    for (const script of Object.values(EVERY_SCRIPT)) {
      for (const match of script.matchAll(/\b(?:stop|exit|gone) (\d+)/g)) {
        const code = Number(match[1]);
        if (code > 1) {
          expect(hostFailure(code, "")).not.toContain("exit code");
        }
      }
    }
    expect(hostFailure(77, "")).toBe("the disk has too little room");
    expect(hostFailure(77, "first\nsecond")).toBe("first second");
    expect(hostFailure(3, "")).toBe("the machine answered with exit code 3");
  });

  test("the hub installs only the container part of Incus, from a key it checked, and keeps it from changing on its own", () => {
    const { prepare, update, undo } = ROOT_SCRIPTS;
    expect(prepare).toContain(`fpr=${ZABBLY_FINGERPRINT}`);
    expect(prepare).toContain('[ "$got" = "$fpr" ] ||');
    expect(prepare).toContain("of more than one key");
    expect(prepare).toContain('chmod 600 "$dir/lock"');
    expect(prepare).toContain("URIs: https://pkgs.zabbly.com/incus/stable");
    expect(prepare).toContain("apt_ install -y incus-base ||");
    expect(prepare).toContain("apt-mark hold $held");
    expect(prepare).toContain(`user=${INCUS_MANAGER}`);
    expect(prepare).toContain(`incus storage create ${STORAGE_POOL} btrfs`);
    expect(STORAGE_POOL).not.toBe("apex");
    expect(prepare).not.toMatch(/mkfs|wipefs|sshd_config|daemon\.json|grub/);
    expect(update).toContain('"incus-base=$target" "incus-client=$target"');
    expect(update).toContain("trap 'apt-mark hold $held");
    expect(update.lastIndexOf("apt-mark hold $held")).toBeGreaterThan(update.indexOf("apt_ install"));
    expect(undo).toContain("containers still live here");
    expect(undo).toContain("APT::AutoRemove::SuggestsImportant=false");
    expect(undo).toContain("systemctl reset-failed 'incus*'");
    for (const script of [prepare, update]) {
      expect(script).toMatch(/ && note hold\nstart_at_boot\n/);
      expect(script).toContain(
        '[ -L "$boot" ] || { note boot; systemctl add-wants multi-user.target incus.service',
      );
    }
    expect(undo).not.toContain("\nstart_at_boot\n");
    expect(undo).toContain('if noted boot; then\n  rm -f "$boot"');
    for (const [task, script] of Object.entries(ROOT_SCRIPTS)) {
      expect(script).toStartWith(`task=${task}\nmode=$1; hub=$2; shift 2\n`);
      expect(script).toContain("LC_ALL=C");
    }
  });
});

describe("parseDetect and checkResult", () => {
  test("an empty Debian 13 machine has nothing in the way and every step to do", () => {
    const found = check({ task: "prepare" });
    expect([found.blockers, found.needsRoom, found.running]).toEqual([[], true, null]);
    expect(found.steps.map((step) => `${step.id}${step.done ? "+" : ""}`)).toEqual([
      "source",
      "incus",
      "storage",
      "user",
      "docker",
      "network",
      "selftest",
    ]);
    expect(found.facts).toEqual({
      system: "Debian GNU/Linux 13 (trixie)",
      kernel: "6.12.0-amd64",
      arch: "amd64",
      freeBytes: 20 * 1024 ** 3,
      docker: false,
      incus: null,
      incusAdmins: [],
    });
    expect(found.args).toEqual([HUB, KEY]);
    expect(found.script).toBe(ROOT_SCRIPTS.prepare);
  });

  test("each machine that does not fit says why", () => {
    const found = check({
      task: "prepare",
      detected: {
        os: "ubuntu 24.04",
        proxmox: "yes",
        arch: "armhf",
        cgroup: "tmpfs",
        container: "lxc",
        lxd: "yes",
        incus: "1:6.0.4-1",
        firewall: "ufw",
        internet: "no",
        sudo: "no",
      },
    });
    expect(found.blockers).toEqual([
      "os",
      "proxmox",
      "arch",
      "system",
      "container",
      "lxd",
      "incus",
      "firewall",
      "internet",
      "sudo",
    ]);
  });

  test("a machine this hub already prepared is continued, not refused, and skips what is done", () => {
    const found = check({ task: "prepare", detected: { ...PREPARED, internet: "no", running: "prepare" } });
    expect(found.blockers).toEqual([]);
    expect(found.steps.filter((step) => step.done).map((step) => step.id)).toEqual([
      "source",
      "incus",
      "storage",
      "user",
      "docker",
    ]);
    expect([found.needsRoom, found.running]).toEqual([false, "prepare"]);
    expect(found.facts?.incusAdmins).toEqual(["olduser"]);
  });

  test("an update names the exact version, and is offered only for an Incus this hub installed", () => {
    const found = check({ task: "update", detected: PREPARED, upkeep: {} });
    expect(found.blockers).toEqual([]);
    expect(found.update).toEqual({ from: UPKEEP.installed, to: UPKEEP.newest });
    expect(found.args).toEqual([HUB, UPKEEP.newest]);
    expect(found.containers).toEqual(["box"]);
    const blocked = (patch: Partial<typeof UPKEEP>) =>
      check({ task: "update", detected: PREPARED, upkeep: patch }).blockers;
    expect(blocked({ byhub: "no" })).toEqual(["foreign"]);
    expect(blocked({ installed: "", newest: "" })).toEqual(["foreign"]);
    expect(blocked({ newest: "" })).toEqual(["unknown"]);
    expect(blocked({ newest: UPKEEP.installed, newer: "no" })).toEqual(["newest"]);
  });

  test("there is something to undo only where the hub left its list", () => {
    expect(check({ task: "undo" }).blockers).toEqual(["nothing"]);
    expect(check({ task: "undo", detected: PREPARED }).blockers).toEqual([]);
    expect(check({ task: "undo", detected: PREPARED }).args).toEqual([HUB]);
  });

  test("a machine cannot flood or spoof the page through its answers", () => {
    const found = check({
      task: "prepare",
      detected: {
        system: `${"x".repeat(5000)}\u0007`,
        admins: `apex-incus,<b>root</b>,${Array.from({ length: 50 }, (_, index) => `u${index}`).join(",")}`,
        running: "format-disk",
      },
    });
    expect(found.facts?.system).toBe("x".repeat(80));
    expect(found.facts?.incusAdmins).toHaveLength(19);
    expect(found.facts?.incusAdmins).not.toContain("<b>root</b>");
    expect(found.running).toBeNull();
    expect(parseDetect("os=debian 13\n")).toBeNull();
    expect(parseDetect("apex\nos=debian 13\n")).toBeNull();
  });
});

describe("parseUpkeep", () => {
  test("a current machine asks for nothing", () => {
    expect(upkeep({ newest: UPKEEP.installed, newer: "no" })).toEqual({
      checkedAt: 5,
      incus: {
        installed: UPKEEP.installed,
        newest: UPKEEP.installed,
        newer: false,
        byHub: true,
        held: true,
      },
      reboot: null,
      autoUpdates: true,
    });
  });

  test("a newer Incus, a waiting kernel and missing automatic updates are told apart", () => {
    const found = upkeep({
      kernels: "6.12.121+deb13-amd64 6.12.122+deb13-amd64 6.12.130+deb13-cloud-amd64",
      auto: ",,,enabled",
    });
    expect(found?.incus?.newer).toBe(true);
    expect(found?.reboot).toEqual({
      running: "6.12.121+deb13-amd64",
      installed: "6.12.122+deb13-amd64",
    });
    expect(found?.autoUpdates).toBe(false);
    expect(upkeep({ reboot: "yes" })?.reboot).toEqual({ running: UPKEEP.running, installed: null });
  });

  test("automatic updates count only when the tool, its switch and its timer are all on", () => {
    const auto = (value: string) => upkeep({ auto: value })?.autoUpdates;
    expect(auto("installed,1,1,enabled")).toBe(true);
    expect(auto("installed,0,1,enabled")).toBe(false);
    expect(auto("installed,,0,enabled")).toBe(false);
    expect(auto("installed,,1,disabled")).toBe(false);
    const { auto: _, ...others } = UPKEEP;
    expect(parseUpkeep(lines(others), 5)?.autoUpdates).toBeNull();
  });

  test("a machine without its own kernel or Incus has neither note, and half an answer is none", () => {
    const { installed: _, ...others } = UPKEEP;
    const found = parseUpkeep(lines({ ...others, kernels: "" }), 5);
    expect([found?.reboot, found?.incus]).toEqual([null, null]);
    expect(parseUpkeep("apex\nrunning=6.12.1\n", 5)).toBeNull();
    expect(upkeep({ newest: "7.8; rm -rf /", newer: "yes" })?.incus).toMatchObject({
      newest: null,
      newer: false,
    });
  });

  test("kernels are compared within their own flavour, by number", () => {
    expect(waitingKernel("6.1.0-28-amd64", ["6.1.0-9-amd64", "6.1.0-28-amd64"])).toBeNull();
    expect(waitingKernel("6.1.0-9-amd64", ["6.1.0-28-amd64", "6.1.0-27-amd64"])).toBe("6.1.0-28-amd64");
    expect(waitingKernel("6.8.0-45-generic", ["6.8.0-50-generic", "6.11.0-9-lowlatency"])).toBe(
      "6.8.0-50-generic",
    );
    expect(waitingKernel("6.8.12-4-pve", ["6.8.12-10-pve"])).toBe("6.8.12-10-pve");
  });
});

const UPKEEP_FAKES = `timeout() { shift; "$@"; }
sync() { echo flush >&2; }
incus() { return "$FAKE_SYNC"; }
id() { echo "$FAKE_GROUPS"; }
curl() { :; }
apt-config() { :; }
apt-mark() { :; }
apt-cache() { :; }
dpkg-query() { return 1; }
systemctl() { :; }
`;

describe.skipIf(Bun.which("sh") === null)("the check of a machine with containers", () => {
  const checked = (groups: string, syncCode = 0) => {
    const run = Bun.spawnSync(["sh", "-c", `${UPKEEP_FAKES}${UPKEEP_SCRIPT}`, "sh", HUB], {
      env: { ...process.env, FAKE_GROUPS: groups, FAKE_SYNC: String(syncCode) },
    });
    return {
      code: run.exitCode,
      read: parseUpkeep(run.stdout.toString(), 5) !== null,
      saved: run.stderr.toString().includes("flush"),
    };
  };

  test("has Incus write down which containers run, so that they come back after a power cut", () => {
    expect(UPKEEP_SCRIPT).toContain(SAVE_FOR_BOOT);
    expect(checked(`${INCUS_MANAGER} incus-admin`)).toEqual({ code: 0, read: true, saved: true });
  });

  test("still reads the machine when Incus does not answer, and leaves Incus alone for anyone else", () => {
    expect(checked(`${INCUS_MANAGER} incus-admin`, 1)).toEqual({ code: 0, read: true, saved: false });
    expect(checked("ops sudo incus")).toEqual({ code: 0, read: true, saved: false });
  });
});

describe("parsePoll", () => {
  test("follows the root steps while the run goes, and reads its end", () => {
    expect(parsePoll("apex\nrunning\n== task update\n== check\n== source\n")).toEqual({
      state: "running",
      task: "update",
      steps: ["check", "source"],
    });
    expect(parsePoll("apex\nexit 0\n== task prepare\n== check\n== done\napex\nok\n")).toEqual({
      state: "exited",
      task: "prepare",
      ok: true,
      steps: ["check", "done"],
      error: "",
    });
  });

  test("a failed or vanished run reports the machine's own reason", () => {
    expect(
      parsePoll("apex\nexit 77\n== check\n!! the disk has room for less than 50 GB and 2 GB spare\n"),
    ).toMatchObject({
      state: "exited",
      ok: false,
      error: "the disk has room for less than 50 GB and 2 GB spare",
    });
    expect(parsePoll("apex\nexit 0\n== check\n")).toMatchObject({ ok: false });
    expect(parsePoll("apex\nlost\n== check\n")).toMatchObject({
      state: "lost",
      error: "the job stopped on the machine without a result",
    });
    expect(parsePoll("nothing")).toBeNull();
  });
});

describe("parseSelfTest", () => {
  test("passes only when the internet works and every host address stays closed", () => {
    expect(parseSelfTest("apex\ninternet yes\nhttps yes\nclosed 10.0.0.1 yes\nend\n")?.ok).toBe(true);
    expect(parseSelfTest("apex\ninternet yes\nhttps yes\nclosed 10.0.0.1 no\nend\n")?.ok).toBe(false);
    expect(parseSelfTest("apex\ninternet yes\nhttps yes\nend\n")?.ok).toBe(false);
    expect(parseSelfTest("apex\ninternet yes\nhttps yes\nclosed 10.0.0.1 yes\n")).toBeNull();
  });
});

describe("containers across an update", () => {
  const instance = (name: string, status = "Running", size = "20GiB", used = "2026-12-23T10:00:00Z") => ({
    name,
    status,
    last_used_at: used,
    expanded_devices: { root: { type: "disk", size }, eth0: { type: "nic" } },
    config: { ignored: true },
  });

  test("only this hub's containers count", () => {
    const found = parseMembers(
      `apex\n${JSON.stringify([
        instance(`ah-${HUB}-m1`),
        instance(`ah-${HUB}-selftest`),
        instance("someone-else"),
        instance(`ah-${HUB}-m2`, "Stopped"),
      ])}\n`,
      HUB,
    );
    expect(found).toEqual([
      { name: `ah-${HUB}-m1`, running: true, startedAt: "2026-12-23T10:00:00Z", size: "20GiB" },
      { name: `ah-${HUB}-m2`, running: false, startedAt: "2026-12-23T10:00:00Z", size: "20GiB" },
    ]);
    expect(parseMembers("apex\n{not json", HUB)).toBeNull();
    expect(parseMembers("[]", HUB)).toBeNull();
  });

  test("a container that is gone, stopped, restarted or changed in size did not come through", () => {
    const one: Member = { name: "one", running: true, startedAt: "a", size: "20GiB" };
    expect(lostMembers([one], [one])).toEqual([]);
    expect(lostMembers([one], [])).toEqual(["one"]);
    expect(lostMembers([one], [{ ...one, running: false }])).toEqual(["one"]);
    expect(lostMembers([one], [{ ...one, startedAt: "b" }])).toEqual(["one"]);
    expect(lostMembers([one], [{ ...one, size: "" }])).toEqual(["one"]);
    const off = { ...one, running: false };
    expect(lostMembers([off], [{ ...off, running: true, startedAt: "b" }])).toEqual([]);
  });
});

test("the exit code of a job on the machine becomes its reason", () => {
  const stopped = "apex\nexit 77\n== task prepare\n!! the disk has room for less than 40 GB\n";
  expect(pollExit(stopped)).toBe(77);
  expect(pollExit("apex\nrunning\n")).toBeNull();
  expect(exitReason("host", pollExit(stopped), "the disk has room for less than 40 GB")).toEqual({
    problem: "host_77",
  });
  expect(exitReason("host", null, "odd")).toEqual({ problem: "host_failed", params: { detail: "odd" } });
});
