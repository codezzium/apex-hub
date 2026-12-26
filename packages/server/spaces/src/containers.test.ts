import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  failureText,
  IMAGE_RECIPE,
  IMAGE_SCRIPT,
  ISOLATION_SCRIPT,
  imageNames,
  incusNames,
  noteReason,
  PROVISION_SCRIPT,
  parseImage,
  parseIsolation,
  parseProvision,
  REMOVE_SCRIPT,
  resizeRefused,
} from "./containers";

setDefaultTimeout(30_000);

const SCRIPTS = {
  isolation: ISOLATION_SCRIPT,
  image: IMAGE_SCRIPT,
  provision: PROVISION_SCRIPT,
  remove: REMOVE_SCRIPT,
};

describe("container scripts", () => {
  test("the hub's Incus names fit Incus and Linux limits and stay apart from the host's own", () => {
    const names = incusNames("f9eba180efcf19c3");
    expect(names).toEqual({
      network: "ahf9eba180",
      acl: "ah-f9eba180efcf19c3-isolation",
      profile: "ah-f9eba180efcf19c3",
    });
    expect(names.network.length).toBeLessThanOrEqual(15);
    expect(Object.values(names)).not.toContain("default");
    expect(Object.values(names)).not.toContain("incusbr0");
  });

  test("no incus call can wait on the SSH channel's input", () => {
    for (const [name, script] of Object.entries(SCRIPTS)) {
      const calls = script
        .split("\n")
        .filter((line) => /(^|[\s($])incus\s/.test(line) && !line.includes("command -v incus"));
      expect(calls.length).toBeGreaterThan(0);
      for (const line of calls) {
        const fed = /\|\s*incus\s/.test(line);
        expect({ name, line, guarded: fed || line.includes("</dev/null") }).toEqual({
          name,
          line,
          guarded: true,
        });
      }
    }
  });

  test("the profile keeps containers apart, blocks btrfs subvolumes and lets Docker run", () => {
    for (const rule of ["ipv4_filtering", "mac_filtering", "port_isolation"]) {
      expect(ISOLATION_SCRIPT).toContain(`security.${rule}: "true"`);
    }
    expect(ISOLATION_SCRIPT).toContain('security.nesting: "true"');
    expect(ISOLATION_SCRIPT).toContain("security.acls.default.ingress.action=reject");
    expect(ISOLATION_SCRIPT).toContain("ipv6.address=none");
    expect(ISOLATION_SCRIPT).toContain("ip -4 -o addr show scope global");
    expect(PROVISION_SCRIPT).toContain('-p "$prof"');
    expect(REMOVE_SCRIPT).toContain("|| exit 92");
    expect(REMOVE_SCRIPT).not.toContain('incus info "$c"');
  });

  test.skipIf(Bun.which("sh") === null)("the scripts parse as shell", () => {
    for (const script of [...Object.values(SCRIPTS), IMAGE_RECIPE]) {
      const checked = Bun.spawnSync(["sh", "-n"], { stdin: new TextEncoder().encode(script) });
      expect(checked.stderr.toString()).toBe("");
      expect(checked.exitCode).toBe(0);
    }
  });

  test("the isolation answer is read only when the pool can limit disk size", () => {
    expect(parseIsolation("noise\napex\nahf9eba180\ndefault\nbtrfs\n")).toEqual({
      network: "ahf9eba180",
      pool: "default",
      driver: "btrfs",
    });
    expect(parseIsolation("apex\nahf9eba180\ndefault\ndir\n")).toBeNull();
    expect(parseIsolation("apex\nah net\ndefault\nzfs\n")).toBeNull();
    expect(parseIsolation("ahf9eba180\ndefault\nbtrfs\n")).toBeNull();
  });

  test("the hub's image carries ssh, Docker and Claude, is sealed, and gets a new name when its recipe changes", () => {
    for (const piece of [
      "openssh-server",
      "docker.io",
      "docker-compose",
      "poppler-utils",
      "unzip",
      "claude.ai/install.sh",
      "ssh-keygen -A",
    ]) {
      expect(IMAGE_RECIPE).toContain(piece);
    }
    expect(IMAGE_RECIPE).toContain("rm -f /etc/ssh/ssh_host_*");
    expect(IMAGE_RECIPE).toContain("truncate -s 0 /etc/machine-id");
    const names = imageNames("f9eba180efcf19c3");
    expect(names.alias).toMatch(/^ah-f9eba180efcf19c3-base-[0-9a-f]{8}$/);
    expect(names.alias.startsWith(names.prefix)).toBe(true);
    expect(names.build).toBe("ah-f9eba180efcf19c3-imagebuild");
    expect(IMAGE_SCRIPT).toContain("flock -w");
    expect(IMAGE_SCRIPT).toContain('incus init "$alias" "$build"');
    expect(PROVISION_SCRIPT).not.toContain("apt-get");
    expect(PROVISION_SCRIPT).not.toContain("systemctl enable --now");
    expect(parseImage("apex\nah-f9eba180efcf19c3-base-1a2b3c4d\nready\n")).toBe(
      "ah-f9eba180efcf19c3-base-1a2b3c4d",
    );
    expect(parseImage("apex\nah-f9eba180efcf19c3-base-1a2b3c4d\nmaybe\n")).toBeNull();
  });

  test("failures name the cause", () => {
    expect(failureText(81, "the storage pool default uses the dir driver")).toBe(
      "containers need a storage pool that can limit disk size (btrfs, zfs, lvm): the storage pool default uses the dir driver",
    );
    expect(failureText(86, "")).toContain("cannot reach the internet");
  });
});

const FAKES = `sleep() { :; }
ip() { echo '2: eth0    inet 203.0.113.9/24 brd 203.0.113.255 scope global eth0'; }
incus() {
  printf '%s\\n' "$*" >> "$FAKE/calls"
  case "$*" in
    "profile device get default root pool") echo big ;;
    "storage show big") printf 'name: big\\ndriver: %s\\n' "$FAKE_DRIVER" ;;
    "network acl show "*) test -f "$FAKE/acl" ;;
    "network acl create "*) : > "$FAKE/acl" ;;
    "network acl edit "*) cat > "$FAKE/acl" ;;
    "network show "*) test -f "$FAKE/network" ;;
    "network create "*) : > "$FAKE/network" ;;
    "network get "*) echo 10.9.8.1/24 ;;
    "network set "*) ;;
    "profile show "*) test -f "$FAKE/profile" && cat "$FAKE/profile" && printf 'name: %s\\nused_by: []\\nproject: default\\n' "$3" ;;
    "profile create "*) printf 'config: {}\\ndescription: ""\\ndevices: {}\\n' > "$FAKE/profile" ;;
    "profile get "*) sed -n "s/^  $4: *//p" "$FAKE/profile" | tr -d '"' ;;
    "profile edit "*)
      if test -f "$FAKE/refuse"; then echo 'Error: no such pool' >&2; return 1; fi
      cat > "$FAKE/profile"
      test -s "$FAKE/busy" || return 0
      read -r left < "$FAKE/busy"
      if test "$left" -gt 1; then echo $((left - 1)) > "$FAKE/busy"; else : > "$FAKE/busy"; fi
      printf 'Error: The following instances failed to update (profile change still saved):\\n - Project: default, Instance: box: Instance is busy running a "start" operation\\n' >&2
      return 1 ;;
    *) return 99 ;;
  esac
}
`;

describe.skipIf(Bun.which("sh") === null)("the isolation script against a fake incus", () => {
  let home = "";

  const state = (name: string): string => join(home, name);

  const inHost = <T>(work: () => T): T => {
    home = mkdtempSync(join(tmpdir(), "apex-host-"));
    try {
      return work();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };

  const isolate = (cpus: string, mem: string, driver = "btrfs") => {
    writeFileSync(state("calls"), "");
    const run = Bun.spawnSync(
      ["sh", "-c", `${FAKES}${ISOLATION_SCRIPT}`, "sh", "ahf9", "ah-acl", "ah-prof", cpus, mem, "3"],
      { env: { ...process.env, FAKE: home.replaceAll("\\", "/"), FAKE_DRIVER: driver } },
    );
    return {
      code: run.exitCode,
      answer: parseIsolation(run.stdout.toString()),
      said: run.stderr.toString(),
      edits: readFileSync(state("calls"), "utf8")
        .split("\n")
        .filter((line) => line.startsWith("profile edit")).length,
      profile: existsSync(state("profile")) ? readFileSync(state("profile"), "utf8") : null,
    };
  };

  test("a first run sets everything up, and a second one leaves the profile alone", () => {
    inHost(() => {
      const first = isolate("", "");
      expect(first).toMatchObject({
        code: 0,
        edits: 1,
        answer: { network: "ahf9", pool: "big", driver: "btrfs" },
      });
      for (const request of [1342215182, 1342215192, 1342215169, 1342215191]) {
        expect(first.profile).toContain(`    ioctl errno 1 [1,${request},SCMP_CMP_MASKED_EQ,4294967295]\n`);
      }
      expect(first.profile).not.toContain("limits.");
      const rules = readFileSync(state("acl"), "utf8");
      for (const place of [
        "10.0.0.0/8",
        "169.254.0.0/16",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "203.0.113.9/32",
      ]) {
        expect(rules).toContain(`- action: reject\n  destination: ${place}\n  state: enabled\n`);
      }
      expect(rules).toContain("ingress:\n- action: allow\n  source: 10.9.8.1/32\n");
      expect(isolate("", "")).toMatchObject({ code: 0, edits: 0, profile: first.profile });
    });
  });

  test("caps are written once, stay when the pool is gone, and go when they are cleared", () => {
    inHost(() => {
      const capped = isolate("2", "4");
      expect(capped).toMatchObject({ code: 0, edits: 1 });
      expect(capped.profile).toStartWith(
        'config:\n  limits.cpu: "2"\n  limits.memory: 4GiB\n  security.nesting:',
      );
      expect(isolate("keep", "keep")).toMatchObject({ code: 0, edits: 0, profile: capped.profile });
      const cleared = isolate("", "");
      expect(cleared).toMatchObject({ code: 0, edits: 1 });
      expect(cleared.profile).not.toContain("limits.");
      expect(isolate("2; id", "").code).toBe(84);
    });
  });

  test("a container that is just starting is waited for, and the change is offered to it again as a change", () => {
    inHost(() => {
      isolate("", "");
      writeFileSync(state("busy"), "1");
      const later = isolate("3", "");
      expect(later).toMatchObject({ code: 0, edits: 3 });
      expect(later.profile).toContain('limits.cpu: "3"');
    });
  });

  test("a change that cannot be made leaves the old profile and says why", () => {
    inHost(() => {
      const before = isolate("", "").profile;
      writeFileSync(state("busy"), "1000");
      const stuck = isolate("3", "");
      expect(stuck).toMatchObject({ code: 84, answer: null, profile: before });
      expect(stuck.said).toContain('Instance is busy running a "start" operation');
      rmSync(state("busy"));
      writeFileSync(state("refuse"), "");
      expect(isolate("3", "")).toMatchObject({ code: 84, said: "Error: no such pool\n", profile: before });
    });
  });

  test("a storage pool that cannot limit disk size is refused", () => {
    inHost(() => {
      expect(isolate("", "", "dir")).toMatchObject({ code: 81, answer: null, edits: 0 });
    });
  });
});

const HOST_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBox";

const OPENING = `sleep() { :; }
timeout() { shift; "$@"; }
sync() { echo flush >> "$FAKE/calls"; }
incus() {
  printf '%s\\n' "$*" >> "$FAKE/calls"
  case "$*" in
    "info "*) return 1 ;;
    "list "*) echo '10.196.99.20 (eth0)' ;;
    *ssh_host_ed25519_key.pub) echo '${HOST_KEY} root@box' ;;
    "admin sql "*) return "$FAKE_SYNC" ;;
  esac
}
`;

describe.skipIf(Bun.which("sh") === null)("a new container after a power cut", () => {
  const open = (syncCode: number) => {
    const home = mkdtempSync(join(tmpdir(), "apex-open-"));
    try {
      writeFileSync(join(home, "calls"), "");
      const run = Bun.spawnSync(
        [
          "sh",
          "-c",
          `${OPENING}${PROVISION_SCRIPT}`,
          "sh",
          "ah-box",
          "base",
          "ssh-ed25519 AAAA",
          "20GiB",
          "prof",
        ],
        { env: { ...process.env, FAKE: home.replaceAll("\\", "/"), FAKE_SYNC: String(syncCode) } },
      );
      return {
        code: run.exitCode,
        made: parseProvision(run.stdout.toString()),
        calls: readFileSync(join(home, "calls"), "utf8").trim().split("\n"),
      };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };
  const made = { address: "10.196.99.20", hostKey: HOST_KEY.split(" ")[1] ?? "", claude: true };

  test("Incus writes down that it runs, on the disk, so that the machine starts it again", () => {
    const opened = open(0);
    expect(opened).toMatchObject({ code: 0, made });
    expect(opened.calls.slice(-2)).toEqual(["admin sql global .sync", "flush"]);
    expect(opened.calls.findIndex((call) => call.startsWith("launch "))).toBeLessThan(
      opened.calls.indexOf("admin sql global .sync"),
    );
  });

  test("the container is there also when Incus cannot write it down", () => {
    const opened = open(1);
    expect(opened).toMatchObject({ code: 0, made });
    expect(opened.calls.at(-1)).toBe("admin sql global .sync");
  });
});

describe("why a container failed", () => {
  test("is read back from the stored sentence, also from an older hub", () => {
    expect(noteReason("incus is not installed on the host", "box")).toEqual({ problem: "container_93" });
    expect(noteReason(failureText(96, "no lease\n"), "box")).toEqual({ problem: "container_96" });
    expect(noteReason("something else", "box")).toEqual({
      problem: "container_failed",
      params: { detail: "something else" },
    });
    expect(noteReason(failureText(3, ""), "box")).toEqual({
      problem: "tool_exit_code",
      params: { code: "3" },
    });
    const away = "the machine under box cannot be reached; ask an admin of this hub";
    expect(noteReason(away, "box")).toEqual({ problem: "container_host_away", params: { name: "box" } });
  });

  test("a refused disk size keeps its sentence and code", () => {
    const small = resizeRefused(79, "");
    expect([small.code, small.message, small.detail]).toEqual([
      "conflict",
      failureText(79, ""),
      { problem: "disk_in_use" },
    ]);
    expect(resizeRefused(1, "Error: odd").detail).toEqual({
      problem: "incus_refused",
      params: { detail: "Error: odd" },
    });
  });
});
