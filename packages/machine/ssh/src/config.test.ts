import { describe, expect, test } from "bun:test";
import {
  type CommandRunner,
  expandProxyCommand,
  isValidHost,
  parseJumpSpec,
  parseSshG,
  renderHostBlock,
  resolveTarget,
  splitJumps,
  targetFromSshG,
} from "./config";
import { SshError } from "./errors";

const SAMPLE = [
  "host m1",
  "user dev",
  "hostname 10.0.0.5",
  "port 2222",
  "identityfile ~/.ssh/id_ed25519",
  "identityfile /data/ssh/id_ed25519",
  "proxyjump jump,dev@inner:2200",
  "proxycommand none",
  "hostkeyalias none",
  "serveraliveinterval 15",
  "serveralivecountmax 4",
  "connecttimeout none",
  "kexalgorithms curve25519-sha256,ecdh-sha2-nistp256",
  "ciphers aes128-gcm@openssh.com",
  "macs hmac-sha2-256",
  "hostkeyalgorithms ssh-ed25519",
  "",
].join("\r\n");

describe("ssh -G parsing", () => {
  test("keeps every value of repeated keys and lower-cases names", () => {
    const values = parseSshG("IdentityFile a\nidentityfile b\nUser x\n  \nnovalue\n");
    expect(values.identityfile).toEqual(["a", "b"]);
    expect(values.user).toEqual(["x"]);
    expect(values.novalue).toBeUndefined();
  });

  test("builds a target", () => {
    const target = targetFromSshG("m1", parseSshG(SAMPLE));
    expect(target).toEqual({
      alias: "m1",
      host: "10.0.0.5",
      port: 2222,
      user: "dev",
      identityFiles: ["~/.ssh/id_ed25519", "/data/ssh/id_ed25519"],
      hostKeyAlias: null,
      proxyJump: "jump,dev@inner:2200",
      proxyCommand: null,
      serverAliveInterval: 15,
      serverAliveCountMax: 4,
      connectTimeout: null,
      kex: ["curve25519-sha256", "ecdh-sha2-nistp256"],
      ciphers: ["aes128-gcm@openssh.com"],
      macs: ["hmac-sha2-256"],
      hostKeyAlgorithms: ["ssh-ed25519"],
    });
  });

  test("rejects missing or bad values", () => {
    expect(() => targetFromSshG("x", parseSshG("user dev\n"))).toThrow("has no hostname or user");
    expect(() => targetFromSshG("x", parseSshG("user dev\nhostname h\nport 99999\n"))).toThrow("bad port");
    expect(() => targetFromSshG("x", parseSshG("user dev\nhostname h\nport abc\n"))).toThrow("bad port");
    expect(() => targetFromSshG("x", parseSshG("user dev\nhostname h\nconnecttimeout -1\n"))).toThrow(
      "bad ConnectTimeout",
    );
  });
});

describe("resolveTarget", () => {
  test("passes config, user and port to ssh -G", async () => {
    const calls: string[][] = [];
    const run: CommandRunner = async (command, args) => {
      calls.push([command, ...args]);
      return { code: 0, stdout: "user dev\nhostname h\nport 22\n", stderr: "" };
    };
    const target = await resolveTarget("m1", {
      configPath: "/data/ssh/config",
      user: "ops",
      port: 2200,
      run,
    });
    expect(target.host).toBe("h");
    expect(calls).toEqual([["ssh", "-G", "-F", "/data/ssh/config", "-l", "ops", "-p", "2200", "m1"]]);
  });

  test("refuses unsafe aliases and users before running anything", async () => {
    const run: CommandRunner = async () => {
      throw new Error("must not run");
    };
    for (const alias of ["-oProxyCommand=x", "a b", "", "a;b"]) {
      await expect(resolveTarget(alias, { configPath: "c", run })).rejects.toThrow("invalid ssh alias");
    }
    for (const user of ["-x", "Root", "a b", "x".repeat(40)]) {
      await expect(resolveTarget("m1", { configPath: "c", user, run })).rejects.toThrow("invalid ssh user");
    }
  });

  test("reports ssh -G failures as config errors", async () => {
    const run: CommandRunner = async () => ({ code: 255, stdout: "", stderr: "Bad configuration option\n" });
    const error = await resolveTarget("m1", { configPath: "c", run }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SshError);
    expect((error as SshError).code).toBe("config");
    expect((error as SshError).message).toContain("Bad configuration option");
  });
});

describe("ProxyJump specs", () => {
  test("parse user, host and port", () => {
    expect(parseJumpSpec("jump")).toEqual({ user: null, host: "jump", port: null });
    expect(parseJumpSpec("dev@10.0.0.1:2200")).toEqual({ user: "dev", host: "10.0.0.1", port: 2200 });
    expect(parseJumpSpec("[fe80::1]:22")).toEqual({ user: null, host: "fe80::1", port: 22 });
    expect(splitJumps("a,b@c:3")).toEqual([
      { user: null, host: "a", port: null },
      { user: "b", host: "c", port: 3 },
    ]);
  });

  test("reject malformed hops", () => {
    for (const bad of ["", "a b", "a:99999", "a:0", "@x", "a:b:c"]) {
      expect(() => parseJumpSpec(bad)).toThrow(SshError);
    }
  });
});

describe("ProxyCommand expansion", () => {
  test("replaces the supported tokens only", () => {
    const target = targetFromSshG("via", parseSshG("user dev\nhostname inner\nport 2200\n"));
    expect(expandProxyCommand("ssh -W %h:%p -l %r jump # %n %% %x", target)).toBe(
      "ssh -W inner:2200 -l dev jump # via % %x",
    );
  });
});

describe("renderHostBlock", () => {
  test("writes a complete block", () => {
    expect(
      renderHostBlock({
        alias: "m_1",
        hostName: "10.0.0.5",
        port: 2222,
        user: "dev",
        proxyJump: ["jump", "dev@inner:22"],
        identityFile: "/data/ssh/id_ed25519",
      }),
    ).toBe(
      [
        "Host m_1",
        "  HostName 10.0.0.5",
        "  Port 2222",
        "  User dev",
        "  ProxyJump jump,dev@inner:22",
        '  IdentityFile "/data/ssh/id_ed25519"',
        "  IdentitiesOnly yes",
        "  BatchMode yes",
        "",
      ].join("\n"),
    );
  });

  test("refuses values that could inject options", () => {
    const base = { alias: "m1", hostName: "h", identityFile: "/k" };
    const bad = [
      { ...base, alias: "m1\n  ProxyCommand evil" },
      { ...base, alias: "*" },
      { ...base, hostName: "h ProxyCommand=evil" },
      { ...base, hostName: "h\nx" },
      { ...base, user: "dev\n" },
      { ...base, port: 0 },
      { ...base, identityFile: "/k\nProxyCommand evil" },
      { ...base, identityFile: '/a"b' },
      { ...base, identityFile: "C:\\keys\\id" },
      { ...base, proxyJump: ["j\nProxyCommand evil"] },
      { ...base, proxyJump: ["BAD USER@j"] },
      { ...base, proxyJump: ["\nj"] },
      { ...base, proxyJump: ["j\n", "k"] },
      { ...base, proxyJump: ["j", " k"] },
      { ...base, proxyJump: ["j,k"] },
    ];
    for (const entry of bad) {
      expect(() => renderHostBlock(entry)).toThrow(SshError);
    }
  });

  test("tells host names and addresses from anything else, at once even for hostile input", () => {
    for (const good of ["h", "box.example.com", "box.example.com.", "10.0.0.1", "[fe80::1]", "a-b.c1"]) {
      expect(isValidHost(good)).toBe(true);
    }
    for (const bad of ["", ".", "a..b", "-a", "a-.b", "a b", "a_b", "a\n", "x".repeat(254)]) {
      expect(isValidHost(bad)).toBe(false);
    }
    const started = performance.now();
    expect(isValidHost(`${"a".repeat(250)}!`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });
});
