import { describe, expect, test } from "bun:test";
import { SshError, type SshFailure } from "./errors";
import { classifyConnectError, hopRef } from "./link";

const hop = { alias: "m_1", name: "atolye.ev", port: 22 };
const caused = (code: string): Error => Object.assign(new Error(`connect ${code}`), { code });

describe("why a machine could not be reached", () => {
  test("comes from the error of the socket", () => {
    const cases: readonly (readonly [Error, SshFailure])[] = [
      [caused("ENOTFOUND"), "no_host"],
      [caused("EAI_AGAIN"), "no_host"],
      [caused("ECONNREFUSED"), "refused"],
      [caused("EHOSTUNREACH"), "no_way"],
      [caused("ENETUNREACH"), "no_way"],
      [caused("ECONNRESET"), "closed"],
      [new Error("Connection lost before handshake"), "closed"],
      [
        Object.assign(new Error("Timed out while waiting for handshake"), { level: "client-timeout" }),
        "timeout",
      ],
      [new Error("Handshake failed: no matching key exchange algorithm"), "other"],
    ];
    for (const [cause, failure] of cases) {
      const error = classifyConnectError(cause, { kind: "none" }, hop, "dev");
      expect({ text: cause.message, failure: error.failure }).toEqual({ text: cause.message, failure });
      expect([error.hop, error.user]).toEqual([hop, "dev"]);
    }
  });

  test("a jump server that forbids or cannot pass the connection on is told apart", () => {
    const failed = (description: string, reason: number): SshFailure =>
      new SshError("unreachable", "the jump host cannot reach ic.ev:22", {
        hop,
        beyond: { host: "ic.ev", port: 22 },
        cause: Object.assign(new Error(`(SSH) Channel open failure: ${description}`), { reason }),
      }).failure;
    expect(failed("open failed", 1)).toBe("blocked");
    expect(failed("Temporary failure in name resolution", 2)).toBe("no_host");
    expect(failed("Name or service not known", 2)).toBe("no_host");
    expect(failed("Connection refused", 2)).toBe("refused");
    expect(failed("No route to host", 2)).toBe("no_way");
    expect(failed("Connection timed out", 2)).toBe("timeout");
  });

  test("a time limit of the hub counts as no answer, a dropped link as closed", () => {
    expect(new SshError("timeout", "the jump host did not reach ic.ev:22 in 20 ms").failure).toBe("timeout");
    expect(new SshError("closed", "the connection to m_1 was lost").failure).toBe("closed");
  });

  test("a hop is named by its real address", () => {
    expect(
      hopRef({
        alias: "m_1",
        host: "atolye.ev",
        port: 2222,
        user: "dev",
        identityFiles: [],
        hostKeyAlias: null,
        proxyJump: null,
        proxyCommand: null,
        serverAliveInterval: 0,
        serverAliveCountMax: 3,
        connectTimeout: null,
        kex: [],
        ciphers: [],
        macs: [],
        hostKeyAlgorithms: [],
      }),
    ).toEqual({ alias: "m_1", name: "atolye.ev", port: 2222 });
  });
});
