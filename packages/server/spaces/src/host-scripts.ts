import {
  type HostBlocker,
  type HostCheck,
  type HostFacts,
  type HostStep,
  type HostTask,
  HostTaskSchema,
  type HostUpkeep,
  INCUS_MANAGER,
  type RootWay,
} from "@apex-hub/protocol";
import { z } from "zod";
import { exitReason, Failure } from "./failures";
import DETECT_SCRIPT from "./scripts/detect.sh" with { type: "text" };
import MEMBERS_SCRIPT from "./scripts/members.sh" with { type: "text" };
import POLL_SCRIPT from "./scripts/poll.sh" with { type: "text" };
import POWER_SCRIPT from "./scripts/power.sh" with { type: "text" };
import PRELUDE from "./scripts/prelude.sh" with { type: "text" };
import PREPARE from "./scripts/prepare.sh" with { type: "text" };
import SELFTEST_SCRIPT from "./scripts/selftest.sh" with { type: "text" };
import START_SCRIPT from "./scripts/start.sh" with { type: "text" };
import UNDO from "./scripts/undo.sh" with { type: "text" };
import UPDATE from "./scripts/update.sh" with { type: "text" };
import UPKEEP_SCRIPT from "./scripts/upkeep.sh" with { type: "text" };

export {
  DETECT_SCRIPT,
  MEMBERS_SCRIPT,
  POLL_SCRIPT,
  POWER_SCRIPT,
  SELFTEST_SCRIPT,
  START_SCRIPT,
  UPKEEP_SCRIPT,
};

export const ZABBLY_FINGERPRINT = "4EFC590696CB15B87C73A3AD82CC8797C838DCFD";
export const STORAGE_POOL = "apex-hub";
export const HOST_JOB_TIMEOUT_MS = 45 * 60_000;
export const SELFTEST_TIMEOUT_MS = 10 * 60_000;

const rootScript = (task: HostTask, body: string): string => `task=${task}\n${PRELUDE}${body}`;

export const ROOT_SCRIPTS: Readonly<Record<HostTask, string>> = {
  prepare: rootScript("prepare", PREPARE),
  update: rootScript("update", UPDATE),
  undo: rootScript("undo", UNDO),
};

const STEPS: Readonly<Record<HostTask, readonly HostStep[]>> = {
  prepare: ["source", "incus", "storage", "user", "docker", "network", "selftest"],
  update: ["package", "network", "members", "selftest"],
  undo: ["objects", "dockerRule", "account", "packages"],
};

export const VERSION = /^[A-Za-z0-9.:~+-]{1,120}$/;
const OS_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;

export function hostDir(hubId: string): string {
  return `/var/lib/apex-hub/${hubId}`;
}

const FAILURES: Readonly<Record<number, string>> = {
  53: "that Incus version is not offered any more",
  54: "Incus cannot go back to an older version",
  55: "removing Incus would remove other packages too",
  56: "containers still live on the machine",
  57: "this hub did not set up Incus on the machine",
  58: "another job of this hub is still running on the machine",
  59: "systemd could not start the job",
  60: "the job could not start",
  61: "only Debian 13 is supported",
  62: "Proxmox hosts are not supported",
  63: "this architecture is not supported",
  64: "the machine needs systemd and cgroup v2",
  65: "LXD is installed",
  66: "Incus is already installed, and not by this hub",
  67: "a firewall manager (ufw or firewalld) is active",
  68: "this machine is itself a container",
  69: "the hub could not let its container network through the firewall of Docker",
  70: "the hub could not install the tools it needs",
  71: "the hub could not download the Incus package key",
  72: "the Incus package key did not match",
  73: "the Incus package source already exists with other settings",
  74: "the hub could not install or remove packages",
  75: "the Incus service does not answer",
  76: "the hub could not set up the storage pool",
  77: "the disk has too little room",
  78: "the storage pool cannot limit disk size",
  79: "the hub could not set up its Incus user",
  92: `${INCUS_MANAGER} cannot run Incus on the machine`,
  93: "incus is not installed on the host",
  95: "incus could not start the test container",
  96: "the test container did not get an address",
};

export function hostError(code: number | null, detail: string): Failure {
  const text = hostFailure(code, detail);
  return new Failure(text, exitReason("host", code, text));
}

export function hostFailure(code: number | null, detail: string): string {
  const known = code === null ? undefined : FAILURES[code];
  const text = detail.trim().split("\n").slice(-3).join(" ").slice(0, 400);
  if (text !== "") {
    return text;
  }
  return known ?? `the machine answered with exit code ${code ?? "none"}`;
}

function valuesOf(stdout: string): ReadonlyMap<string, string> | null {
  const lines = stdout.split("\n");
  const start = lines.lastIndexOf("apex");
  if (start === -1) {
    return null;
  }
  const values = new Map<string, string>();
  for (const line of lines.slice(start + 1)) {
    const at = line.indexOf("=");
    if (at > 0) {
      values.set(line.slice(0, at), line.slice(at + 1, at + 4001).trim());
    }
  }
  return values;
}

const short = (value: string, limit = 80): string =>
  [...value]
    .filter((letter) => letter >= " " && letter !== "\u007f")
    .join("")
    .slice(0, limit);

export interface Detected {
  readonly facts: HostFacts;
  readonly unfit: readonly HostBlocker[];
  readonly offline: boolean;
  readonly manifest: ReadonlySet<string>;
  readonly userReady: boolean;
  readonly running: HostTask | null;
  readonly sudo: boolean;
}

export function parseDetect(stdout: string): Detected | null {
  const values = valuesOf(stdout);
  if (values === null || !values.has("os") || !values.has("manifest")) {
    return null;
  }
  const get = (key: string): string => values.get(key) ?? "";
  const yes = (key: string): boolean => get(key) === "yes";
  const free = Number(get("free"));
  const incus = get("incus") === "" ? null : short(get("incus"));
  const admins = get("admins")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => OS_NAME.test(name))
    .slice(0, 20);
  const [osId, osVersion] = get("os").split(" ");
  const unfit: HostBlocker[] = [];
  if (osId !== "debian" || (osVersion ?? "").split(".")[0] !== "13") {
    unfit.push("os");
  }
  if (yes("proxmox")) {
    unfit.push("proxmox");
  }
  if (!["amd64", "arm64"].includes(get("arch"))) {
    unfit.push("arch");
  }
  if (get("init") !== "systemd" || get("cgroup") !== "cgroup2fs") {
    unfit.push("system");
  }
  if (!["", "none"].includes(get("container"))) {
    unfit.push("container");
  }
  if (yes("lxd")) {
    unfit.push("lxd");
  }
  if (incus !== null && !yes("byhub")) {
    unfit.push("incus");
  }
  if (get("firewall") !== "") {
    unfit.push("firewall");
  }
  const running = HostTaskSchema.safeParse(get("running"));
  return {
    facts: {
      system: short(get("system")),
      kernel: short(get("kernel")),
      arch: short(get("arch")),
      freeBytes: get("free") !== "" && Number.isSafeInteger(free) && free >= 0 ? free : null,
      docker: yes("docker"),
      incus,
      incusAdmins: admins.filter((name) => name !== INCUS_MANAGER),
    },
    unfit,
    offline: get("internet") === "no",
    manifest: new Set(
      get("manifest")
        .split(",")
        .filter((entry) => entry !== ""),
    ),
    userReady: yes("user") && admins.includes(INCUS_MANAGER),
    running: running.success ? running.data : null,
    sudo: yes("sudo"),
  };
}

const parts = (release: string): number[] =>
  (release.match(/\d{1,9}/g) ?? []).slice(0, 8).map((part) => Number(part));

const flavour = (release: string): string => release.replace(/^\d[^-]*-/, "").replace(/^\d+-/, "");

function laterKernel(a: string, b: string): boolean {
  const [left, right] = [parts(a), parts(b)];
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference > 0;
    }
  }
  return false;
}

export function waitingKernel(running: string, installed: readonly string[]): string | null {
  return installed
    .filter((release) => flavour(release) === flavour(running))
    .reduce<string | null>(
      (newest, release) => (laterKernel(release, newest ?? running) ? release : newest),
      null,
    );
}

export function parseUpkeep(stdout: string, at: number): HostUpkeep | null {
  const values = valuesOf(stdout);
  if (values === null || values.get("end") !== "1") {
    return null;
  }
  const get = (key: string): string => values.get(key) ?? "";
  const running = short(get("running"));
  const kernel = waitingKernel(
    running,
    get("kernels")
      .split(" ")
      .filter((release) => /^\d[\w.+~-]{0,79}$/.test(release))
      .slice(0, 30),
  );
  const installed = get("installed");
  const newest = get("newest");
  const [tool, enable, unattended, timer] = get("auto").split(",");
  return {
    checkedAt: at,
    incus: VERSION.test(installed)
      ? {
          installed,
          newest: VERSION.test(newest) ? newest : null,
          newer: VERSION.test(newest) && get("newer") === "yes",
          byHub: get("byhub") === "yes",
          held: get("held") === "yes",
        }
      : null,
    reboot: kernel !== null || get("reboot") === "yes" ? { running, installed: kernel } : null,
    autoUpdates: values.has("auto")
      ? tool === "installed" &&
        enable !== "0" &&
        unattended !== undefined &&
        unattended !== "" &&
        unattended !== "0" &&
        timer === "enabled"
      : null,
  };
}

export type PollState =
  | { readonly state: "running"; readonly task: string | null; readonly steps: string[] }
  | {
      readonly state: "lost" | "exited";
      readonly task: string | null;
      readonly ok: boolean;
      readonly steps: string[];
      readonly error: string;
    };

const ROOT_STEPS = new Set([
  "check",
  "source",
  "incus",
  "storage",
  "user",
  "docker",
  "package",
  "service",
  "objects",
  "packages",
  "done",
]);

export function parsePoll(stdout: string): PollState | null {
  const lines = stdout.split("\n");
  const start = lines.indexOf("apex");
  if (start === -1) {
    return null;
  }
  const head = (lines[start + 1] ?? "").trim();
  const log = lines.slice(start + 2).map((line) => line.trim());
  const task = log.flatMap((line) => /^== task ([a-z]{1,20})$/.exec(line)?.[1] ?? [])[0] ?? null;
  const steps = log.flatMap((line) => {
    const step = /^== ([a-z]{1,20})$/.exec(line)?.[1];
    return step !== undefined && ROOT_STEPS.has(step) ? [step] : [];
  });
  if (head === "running") {
    return { state: "running", task, steps };
  }
  const problem = log.filter((line) => line.startsWith("!! ")).at(-1);
  if (head === "lost") {
    return {
      state: "lost",
      task,
      ok: false,
      steps,
      error: short(problem?.slice(3) ?? "the job stopped on the machine without a result", 400),
    };
  }
  const code = /^exit (\d{1,3})$/.exec(head)?.[1];
  if (code === undefined) {
    return null;
  }
  const ok = Number(code) === 0 && steps.at(-1) === "done";
  return {
    state: "exited",
    task,
    ok,
    steps,
    error: ok ? "" : short(hostFailure(Number(code), problem?.slice(3) ?? ""), 400),
  };
}

export function pollExit(stdout: string): number | null {
  const code = /(?:^|\n)apex\s*\nexit (\d{1,3})\s*(?:\n|$)/.exec(stdout)?.[1];
  return code === undefined ? null : Number(code);
}

export interface SelfTest {
  readonly checks: { readonly name: string; readonly ok: boolean }[];
  readonly ok: boolean;
}

export function parseSelfTest(stdout: string): SelfTest | null {
  const lines = stdout.split("\n").map((line) => line.trim());
  const start = lines.lastIndexOf("apex");
  if (start === -1 || !lines.slice(start).includes("end")) {
    return null;
  }
  const checks = lines
    .slice(start + 1)
    .flatMap((line) => {
      const [name, value, answer] = line.split(" ");
      if (name === "internet" || name === "https") {
        return [{ name, ok: value === "yes" }];
      }
      return name === "closed" && /^[0-9.]{7,15}$/.test(value ?? "")
        ? [{ name: `closed ${value}:22`, ok: answer === "yes" }]
        : [];
    })
    .slice(0, 40);
  return {
    checks,
    ok:
      checks.length > 2 &&
      checks.every((check) => check.ok) &&
      checks.some((check) => check.name.startsWith("closed ")),
  };
}

export interface Member {
  readonly name: string;
  readonly running: boolean;
  readonly startedAt: string;
  readonly size: string;
}

const InstanceSchema = z.object({
  name: z.string(),
  status: z.string(),
  last_used_at: z.string().default(""),
  expanded_devices: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
});

export function parsePower(stdout: string): string[] {
  const lines = stdout.split("\n");
  return lines
    .slice(lines.lastIndexOf("apex") + 1)
    .flatMap((line) => (line.startsWith("strong ") ? [line.slice("strong ".length).trim()] : []));
}

export function parseMembers(stdout: string, hubId: string): Member[] | null {
  const at = stdout.indexOf("apex\n");
  if (at === -1) {
    return null;
  }
  try {
    const parsed = z.array(InstanceSchema).safeParse(JSON.parse(stdout.slice(at + 5)));
    if (!parsed.success) {
      return null;
    }
    return parsed.data
      .filter((entry) => entry.name.startsWith(`ah-${hubId}-m`))
      .map((entry) => {
        const size = entry.expanded_devices.root?.size;
        return {
          name: entry.name,
          running: entry.status === "Running",
          startedAt: entry.last_used_at,
          size: typeof size === "string" ? size : "",
        };
      });
  } catch {
    return null;
  }
}

export function lostMembers(before: readonly Member[], after: readonly Member[]): string[] {
  const now = new Map(after.map((member) => [member.name, member]));
  return before.flatMap((member) => {
    const seen = now.get(member.name);
    return seen === undefined ||
      seen.size !== member.size ||
      (member.running && (!seen.running || seen.startedAt !== member.startedAt))
      ? [member.name]
      : [];
  });
}

export interface CheckInput {
  readonly task: HostTask;
  readonly way: RootWay["kind"];
  readonly access: HostCheck["access"];
  readonly detected: Detected | null;
  readonly upkeep: HostUpkeep | null;
  readonly hubId: string;
  readonly publicKey: string;
  readonly containers: readonly string[];
}

export function checkResult(input: CheckInput): HostCheck {
  const { task, detected, upkeep } = input;
  const manifest = detected?.manifest ?? new Set<string>();
  const installed = manifest.has("incus");
  const incus = upkeep?.incus ?? null;
  const blockers: HostBlocker[] = [];
  if (task === "prepare") {
    blockers.push(...(detected?.unfit ?? []));
    if (detected?.offline === true && !installed) {
      blockers.push("internet");
    }
  }
  if (task === "update" && (detected !== null || upkeep !== null)) {
    if (incus === null || !incus.byHub) {
      blockers.push("foreign");
    } else if (incus.newest === null) {
      blockers.push("unknown");
    } else if (!incus.newer) {
      blockers.push("newest");
    }
  }
  if (task === "undo" && detected !== null && manifest.size === 0) {
    blockers.push("nothing");
  }
  if (input.way === "sudo" && detected !== null && !detected.sudo) {
    blockers.push("sudo");
  }
  const done: Partial<Record<HostStep, boolean>> =
    task === "prepare"
      ? {
          source: installed,
          incus: installed && manifest.has("hold"),
          storage: manifest.has("profile root"),
          user: installed && detected?.userReady === true,
          docker: manifest.has("docker"),
        }
      : {};
  const update =
    task === "update" && incus?.newer === true && incus.newest !== null
      ? { from: incus.installed, to: incus.newest }
      : null;
  return {
    task,
    access: input.access,
    detected: detected !== null,
    facts: detected?.facts ?? null,
    blockers,
    steps: STEPS[task].map((id) => ({ id, done: done[id] ?? false })),
    needsRoom: task === "prepare" && !manifest.has("profile root"),
    running: detected?.running ?? null,
    update,
    containers: [...input.containers],
    publicKey: input.publicKey,
    script: ROOT_SCRIPTS[task],
    args: [
      input.hubId,
      ...(task === "prepare" ? [input.publicKey] : []),
      ...(update === null ? [] : [update.to]),
    ],
  };
}
