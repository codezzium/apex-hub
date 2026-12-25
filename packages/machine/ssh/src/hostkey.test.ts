import { describe, expect, test } from "bun:test";
import { planAlgorithms, preferHostKeys, type Supported } from "./algorithms";
import { parseSshG, targetFromSshG } from "./config";
import { fingerprint, hopKey, hostKeyAlgorithmsFor, keyType, presentedKey, verifyHostKey } from "./hostkey";
import { classifyConnectError } from "./link";

const VECTOR_BLOB = Buffer.from(
  "AAAAC3NzaC1lZDI1NTE5AAAAIGLBnTngdDI4jPQkKK8xCCfvGutYVQ2F0bmgUH1F0XV7",
  "base64",
);
const VECTOR_FINGERPRINT = "SHA256:lQ9AZJbLuy4U93wHROPPej9kDY4d30VSiYspJsxnt38";
const hop = { alias: "m1", name: "10.0.0.5", port: 22 };

describe("host keys", () => {
  test("fingerprints match ssh-keygen", () => {
    expect(fingerprint(VECTOR_BLOB)).toBe(VECTOR_FINGERPRINT);
    expect(keyType(VECTOR_BLOB)).toBe("ssh-ed25519");
    expect(presentedKey(VECTOR_BLOB)).toEqual({
      type: "ssh-ed25519",
      fingerprint: VECTOR_FINGERPRINT,
      key: VECTOR_BLOB.toString("base64"),
    });
  });

  test("key type of a short or broken blob is unknown", () => {
    expect(keyType(new Uint8Array([0, 0]))).toBe("unknown");
    expect(keyType(new Uint8Array([0, 0, 0, 200, 1, 2]))).toBe("unknown");
  });

  test("verification tells unknown, matched and mismatched apart", () => {
    expect(verifyHostKey(VECTOR_BLOB, []).kind).toBe("unknown");
    expect(verifyHostKey(VECTOR_BLOB, [{ type: "ssh-ed25519", fingerprint: VECTOR_FINGERPRINT }]).kind).toBe(
      "matched",
    );
    expect(verifyHostKey(VECTOR_BLOB, [{ type: "ssh-ed25519", fingerprint: "SHA256:other" }]).kind).toBe(
      "mismatch",
    );
  });

  test("pins steer the host key algorithm", () => {
    expect(
      hostKeyAlgorithmsFor([
        { type: "ssh-rsa", fingerprint: "a" },
        { type: "ssh-ed25519", fingerprint: "b" },
        { type: "ssh-ed25519", fingerprint: "c" },
        { type: "weird", fingerprint: "d" },
      ]),
    ).toEqual(["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa", "ssh-ed25519"]);
    expect(preferHostKeys({}, ["ssh-ed25519"])).toEqual({ serverHostKey: ["ssh-ed25519"] });
    expect(preferHostKeys({ serverHostKey: ["ssh-rsa"] }, ["ssh-ed25519"])).toEqual({
      serverHostKey: ["ssh-rsa"],
    });
    expect(preferHostKeys({}, [])).toEqual({});
    expect(hopKey({ alias: "x", name: "h", port: 2200 })).toBe("h:2200");
  });

  test("connect errors are classified with the presented key", () => {
    const presented = presentedKey(VECTOR_BLOB);
    const unknown = classifyConnectError(new Error("x"), { kind: "unknown", presented }, hop);
    expect(unknown.code).toBe("host_key_unknown");
    expect(unknown.presented).toEqual(presented);
    expect(unknown.permanent).toBe(true);
    const mismatch = classifyConnectError(new Error("x"), { kind: "mismatch", presented }, hop);
    expect(mismatch.code).toBe("host_key_mismatch");
    expect(mismatch.message).toContain(VECTOR_FINGERPRINT);
    const none = { kind: "none" } as const;
    const auth = classifyConnectError(
      Object.assign(new Error("All configured authentication methods failed"), {
        level: "client-authentication",
      }),
      none,
      hop,
    );
    expect(auth.code).toBe("auth_failed");
    expect(auth.permanent).toBe(true);
    expect(
      classifyConnectError(Object.assign(new Error("t"), { level: "client-timeout" }), none, hop).code,
    ).toBe("timeout");
    const refused = classifyConnectError(
      Object.assign(new Error("connect ECONNREFUSED"), { level: "client-socket" }),
      none,
      hop,
    );
    expect(refused.code).toBe("unreachable");
    expect(refused.permanent).toBe(false);
  });
});

describe("algorithm planning", () => {
  const defaults = parseSshG(
    "kexalgorithms mlkem768x25519-sha256,curve25519-sha256\nciphers chacha20-poly1305@openssh.com,aes128-gcm@openssh.com\nmacs hmac-sha2-256\nhostkeyalgorithms ssh-ed25519,rsa-sha2-512\n",
  );
  const supported: Supported = {
    kex: ["curve25519-sha256", "ecdh-sha2-nistp256"],
    cipher: ["aes128-gcm@openssh.com", "aes256-gcm@openssh.com"],
    mac: ["hmac-sha2-256"],
    hostKey: ["ssh-ed25519", "rsa-sha2-512"],
  };
  const base: Record<string, string> = {
    user: "dev",
    hostname: "h",
    kexalgorithms: "mlkem768x25519-sha256,curve25519-sha256",
    ciphers: "chacha20-poly1305@openssh.com,aes128-gcm@openssh.com",
    macs: "hmac-sha2-256",
    hostkeyalgorithms: "ssh-ed25519,rsa-sha2-512",
  };
  const target = (overrides: Record<string, string> = {}) => {
    const merged = { ...base, ...overrides };
    const text = Object.entries(merged)
      .map(([key, value]) => `${key} ${value}`)
      .join("\n");
    return targetFromSshG("m1", parseSshG(text));
  };

  test("default lists leave ssh2 on its own defaults", () => {
    expect(planAlgorithms(target(), defaults, supported)).toEqual({
      algorithms: {},
      needsOpenSsh: false,
      notes: [],
    });
  });

  test("explicit lists keep only what ssh2 supports", () => {
    const plan = planAlgorithms(
      target({ kexalgorithms: "curve25519-sha256,sntrup761x25519-sha512" }),
      defaults,
      supported,
    );
    expect(plan.algorithms).toEqual({ kex: ["curve25519-sha256"] });
    expect(plan.needsOpenSsh).toBe(false);
  });

  test("a machine that allows only unsupported algorithms needs OpenSSH", () => {
    const pqOnly = planAlgorithms(target({ kexalgorithms: "mlkem768x25519-sha256" }), defaults, supported);
    expect(pqOnly.needsOpenSsh).toBe(true);
    const chachaOnly = planAlgorithms(
      target({ ciphers: "chacha20-poly1305@openssh.com" }),
      defaults,
      supported,
    );
    expect(chachaOnly.needsOpenSsh).toBe(true);
    expect(chachaOnly.notes[0]).toContain("ciphers");
  });
});
