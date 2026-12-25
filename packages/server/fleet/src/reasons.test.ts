import { describe, expect, test } from "bun:test";
import { SshError, type SshErrorCode, type SshErrorDetails } from "@apex-hub/machine-ssh";
import { HubError, refuse } from "@apex-hub/protocol";
import { claudeProblem } from "./fleet";
import { machineRefusal, probeReason } from "./reasons";

const who = { machine: "Atölye", user: "dev" };
const box = { alias: "m_1", name: "atolye.ev", port: 2222 };
const door = { alias: "kapi.ev", name: "kapi.ev", port: 22 };
const caused = (code: string) => Object.assign(new Error(code), { code });

const reasonOf = (
  code: SshErrorCode,
  details: SshErrorDetails,
  jump: string | null = null,
): ReturnType<typeof probeReason> =>
  probeReason(new SshError(code, "raw text", details), "dev", {
    name: "Atölye",
    alias: "m_1",
    jump,
  });

describe("a refused machine", () => {
  test("keeps the old code and sentence, and gets the reason that fits", () => {
    const cases: readonly (readonly [SshErrorCode, string])[] = [
      ["auth_failed", "machine_refused_key"],
      ["host_key_unknown", "machine_key_unknown"],
      ["host_key_mismatch", "machine_key_changed"],
      ["config", "machine_config"],
      ["unsupported", "machine_handshake"],
      ["unreachable", "machine_away"],
      ["timeout", "machine_away"],
      ["closed", "machine_away"],
    ];
    for (const [code, problem] of cases) {
      const refusal = machineRefusal(new SshError(code, "raw text", { hop: box }), who);
      expect([refusal.code, refusal.retry, refusal.message]).toEqual(["machine_offline", true, "raw text"]);
      expect({ code, problem: refusal.detail?.problem }).toEqual({ code, problem });
      expect(refusal.detail?.params?.machine).toBe("Atölye");
    }
    const known = refuse("space_gone");
    expect(machineRefusal(known, who)).toBe(known);
    expect(machineRefusal(new Error("odd"), who)).toBeInstanceOf(HubError);
  });
});

describe("a failed connection test", () => {
  test("names the address, the port and the user", () => {
    expect(reasonOf("unreachable", { hop: box, cause: caused("ECONNREFUSED") })).toEqual({
      problem: "probe_refused",
      params: { host: "atolye.ev", port: 2222 },
    });
    expect(reasonOf("unreachable", { hop: box, cause: caused("ENOTFOUND") })).toEqual({
      problem: "probe_no_host",
      params: { host: "atolye.ev" },
    });
    expect(reasonOf("timeout", { hop: box }).problem).toBe("probe_timeout");
    expect(reasonOf("auth_failed", { hop: box, user: "ayse" })).toEqual({
      problem: "probe_key_refused",
      params: { host: "atolye.ev", user: "ayse" },
    });
  });

  test("says whether the jump server or the machine behind it is the trouble", () => {
    expect(reasonOf("auth_failed", { hop: door, user: "kapi" }, "kapi.ev")).toEqual({
      problem: "probe_jump_key_refused",
      params: { host: "kapi.ev", user: "kapi" },
    });
    expect(reasonOf("auth_failed", { hop: box }, "kapi.ev")).toEqual({
      problem: "probe_behind_jump_key_refused",
      params: { host: "atolye.ev", user: "dev", jump: "kapi.ev" },
    });
    expect(reasonOf("unreachable", { hop: door, cause: caused("ENOTFOUND") }, "kapi.ev").problem).toBe(
      "probe_jump_no_host",
    );
    const beyond = { host: "atolye.ev", port: 2222 };
    const passed = (cause: Error) => reasonOf("unreachable", { hop: door, beyond, cause }, "kapi.ev");
    expect(passed(Object.assign(new Error("open failed"), { reason: 1 }))).toEqual({
      problem: "probe_jump_blocked",
      params: { host: "atolye.ev", port: 2222, jump: "kapi.ev" },
    });
    expect(passed(new Error("Connection refused")).problem).toBe("probe_behind_jump_refused");
    expect(passed(new Error("Name or service not known")).problem).toBe("probe_behind_jump_no_host");
    expect(reasonOf("timeout", { hop: box }, "kapi.ev").problem).toBe("probe_behind_jump_timeout");
  });

  test("a hub that cannot use the address says why", () => {
    expect(reasonOf("config", {})).toEqual({ problem: "probe_config", params: { detail: "raw text" } });
    expect(probeReason(new Error("odd"), "dev", { name: "Atölye", alias: "m_1", jump: null }).problem).toBe(
      "probe_config",
    );
  });
});

describe("Claude on a machine", () => {
  const grant = { machineName: "Atölye", osUser: "dev", checkedAt: 1, claudeVersion: "2.1.346" };

  test("is missing, too old or fine; an unchecked one is not judged", () => {
    expect(claudeProblem(grant)).toBeNull();
    expect(claudeProblem({ ...grant, checkedAt: null, claudeVersion: null })).toBeNull();
    expect(claudeProblem({ ...grant, claudeVersion: null })).toEqual({
      problem: "claude_missing",
      params: who,
    });
    expect(claudeProblem({ ...grant, claudeVersion: "2.0.0" })).toMatchObject({
      problem: "claude_too_old",
      params: { ...who, version: "2.0.0" },
    });
    expect(claudeProblem({ ...grant, osUser: "apex-incus", claudeVersion: null })).toBeNull();
  });
});
