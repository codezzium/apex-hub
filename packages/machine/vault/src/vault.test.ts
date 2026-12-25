import { describe, expect, test } from "bun:test";
import type { ExecOptions, ExecResult, Transport } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { cleanToken, parseAuthStatus, Vault, VaultError } from "./vault";

const TOKEN = `sk-ant-oat01-${"a".repeat(40)}`;

interface Call {
  readonly command: string;
  readonly stdin: string | undefined;
}

function fakeTransport(reply: (call: Call) => Partial<ExecResult>): { transport: Transport; calls: Call[] } {
  const calls: Call[] = [];
  const transport = stubTransport({
    exec: async (command: string, options?: ExecOptions): Promise<ExecResult> => {
      const call = {
        command,
        stdin: typeof options?.stdin === "string" ? options.stdin : undefined,
      };
      calls.push(call);
      return { code: 0, signal: null, lost: false, stdout: "", stderr: "", ...reply(call) };
    },
  });
  return { transport, calls };
}

describe("vault", () => {
  test("sends the token on stdin only and maps exit codes", async () => {
    const { transport, calls } = fakeTransport((call) =>
      call.command.includes("exit 67") && call.command.includes("'gone'")
        ? { code: 67 }
        : { stdout: "present\n" },
    );
    const vault = new Vault(transport, "hub1");
    await vault.write("acc1", TOKEN);
    expect(calls[0]?.stdin).toBe(TOKEN);
    expect(calls[0]?.command).not.toContain(TOKEN);
    expect(calls[0]?.command).toEndWith("'hub1' 'acc1'");
    expect(await vault.has("acc1")).toBe(true);
    expect(vault.path("acc1")).toBe("~/.local/state/apex-hub/hub1/slots/acc1");
    await expect(vault.read("gone")).rejects.toMatchObject({ code: "missing" });
    await expect(vault.write("acc1", "sk-ant-api03-nope")).rejects.toBeInstanceOf(VaultError);
    await expect(vault.write("../x", TOKEN)).rejects.toMatchObject({ code: "invalid" });
    expect(calls).toHaveLength(3);
  });

  test("reads the account identity through the machine's claude", async () => {
    const { transport, calls } = fakeTransport(() => ({
      stdout: JSON.stringify({ loggedIn: true, email: "ayse@example.com", subscriptionType: "max" }),
    }));
    const info = await new Vault(transport, "hub1").identify("acc1", ["claude"]);
    expect(info).toEqual({ email: "ayse@example.com", plan: "max" });
    expect(calls[0]?.command).toEndWith("'hub1' 'acc1' 'claude'");
    expect(parseAuthStatus("not json")).toEqual({ email: null, plan: null });
    expect(parseAuthStatus(JSON.stringify({ email: "x@y", planTier: "pro" }))).toEqual({
      email: "x@y",
      plan: "pro",
    });
  });

  test("keeps an e-mail and a plan only when they look like one", () => {
    const seen = (email: unknown, plan: unknown) => {
      const info = parseAuthStatus(JSON.stringify({ email, subscriptionType: plan }));
      return [info.email, info.plan];
    };
    const longest = `${"a".repeat(242)}@example.com`;
    expect(seen(longest, "p".repeat(40))).toEqual([longest, "p".repeat(40)]);
    expect(seen(`a${longest}`, "p".repeat(41))).toEqual([null, null]);
    expect(seen("not an address", "max\n")).toEqual([null, null]);
    expect(seen("two words@example.com", 5)).toEqual([null, null]);
    expect(seen("a\u001b[31m@example.com", "ma\u0000x")).toEqual([null, null]);
    expect(seen(`${TOKEN}@example.com`, "sk-ant-oat01-abc")).toEqual([null, null]);
  });

  test("cleans a pasted token and refuses anything else", () => {
    expect(cleanToken(`  ${TOKEN.slice(0, 20)}\n${TOKEN.slice(20)} `)).toBe(TOKEN);
    expect(cleanToken("sk-ant-api03-abcdefghijklmnopqrstuvwxyz")).toBeNull();
    expect(cleanToken(`${TOKEN};rm`)).toBeNull();
  });
});
