import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { appendFile, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { remoteCommand, SLOT_WRITE_SCRIPT } from "@apex-hub/machine-scripts";
import { hopKey, MachineConnection, type PinnedKey } from "@apex-hub/machine-ssh";
import { LoginRelay } from "./login";
import { Vault } from "./vault";

interface TestEnv {
  readonly configPath: string;
  readonly identityFile: string;
  readonly marker: string;
  readonly pins: Readonly<Record<string, readonly PinnedKey[]>>;
}

const envPath = process.env.APEX_SSH_TEST_ENV;
const env: TestEnv | null = envPath === undefined ? null : JSON.parse(await readFile(envPath, "utf8"));
const hubId = `test-${randomBytes(4).toString("hex")}`;
const FAKE_DIR = join(import.meta.dir, "../../../../tools/fake-claude/src");
const TOKEN = `sk-ant-oat01-${randomBytes(30).toString("base64url")}Zq9X`;

describe.skipIf(env === null)("vault against real sshd", () => {
  const e = env as TestEnv;
  let connection: MachineConnection;
  let vault: Vault;
  let fakeMain = "";

  beforeAll(async () => {
    connection = new MachineConnection({
      alias: "m1",
      configPath: e.configPath,
      identityFile: e.identityFile,
      pins: (hop) => e.pins[hopKey(hop)] ?? [],
    });
    vault = new Vault(connection, hubId);
    const home = (await connection.exec('printf %s "$HOME"')).stdout;
    const dir = `${home}/apex-fake-vault-${hubId}`;
    await connection.exec(`mkdir -p '${dir}'`);
    const sftp = await connection.sftp();
    for (const file of (await readdir(FAKE_DIR)).filter((name) => name.endsWith(".ts"))) {
      await sftp.writeFile(`${dir}/${file}`, await readFile(join(FAKE_DIR, file)));
    }
    await sftp.close();
    fakeMain = `${dir}/main.ts`;
  });

  afterAll(async () => {
    await connection
      .exec(`rm -rf "$HOME/.local/state/apex-hub/${hubId}" "$HOME/apex-fake-vault-${hubId}"`)
      .catch(() => undefined);
    await connection.close();
    await appendFile(e.marker, "machine-vault\n");
  });

  test("stores a token privately, reads it back, identifies the account and removes it", async () => {
    expect(await vault.has("acc1")).toBe(false);
    await vault.write("acc1", TOKEN);
    expect(await vault.has("acc1")).toBe(true);
    const slots = `"$HOME/.local/state/apex-hub/${hubId}/slots"`;
    const modes = await connection.exec(`stat -c %a ${slots} ${slots}/acc1 && stat -c %s ${slots}/acc1`);
    expect(modes.stdout.trim().split("\n")).toEqual(["700", "600", String(TOKEN.length)]);
    const listing = await connection.exec(`ls -A "$HOME/.local/state/apex-hub/${hubId}/slots"`);
    expect(listing.stdout.trim()).toBe("acc1");
    expect(await vault.read("acc1")).toBe(TOKEN);
    expect(await vault.identify("acc1", ["bun", fakeMain])).toEqual({
      email: `fake-${TOKEN.slice(-4).toLowerCase()}@example.test`,
      plan: "max",
    });
    await vault.write("acc1", TOKEN.replace("Zq9X", "Wy8V"));
    expect(await vault.read("acc1")).toBe(TOKEN.replace("Zq9X", "Wy8V"));
    await vault.remove("acc1");
    expect(await vault.has("acc1")).toBe(false);
    await expect(vault.read("acc1")).rejects.toMatchObject({ code: "missing" });
    await expect(vault.identify("acc1", ["bun", fakeMain])).rejects.toMatchObject({ code: "missing" });
  });

  test("says so when a token file cannot be removed", async () => {
    await vault.write("acc4", TOKEN);
    const slots = `"$HOME/.local/state/apex-hub/${hubId}/slots"`;
    await connection.exec(`cd ${slots} && mkdir acc4.tmp && touch acc4.tmp/x`);
    await expect(vault.remove("acc4")).rejects.toMatchObject({ code: "failed" });
    await connection.exec(`rm -rf ${slots}/acc4.tmp`);
    await vault.remove("acc4");
    expect(await vault.has("acc4")).toBe(false);
  });

  test("relays claude setup-token over a real terminal and picks up the token", async () => {
    const run = async (code: string) => {
      const seen: string[] = [];
      let token = "";
      let finish: () => void = () => undefined;
      const over = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const relay = new LoginRelay({
        onUrl: (url) => seen.push(url),
        onToken: (value) => {
          token = value;
          finish();
        },
        onFail: (reason) => {
          seen.push(`fail: ${reason}`);
          finish();
        },
      });
      await relay.start(connection, ["bun", fakeMain]);
      const started = Date.now();
      while (seen.length === 0 && Date.now() - started < 15_000) {
        await Bun.sleep(50);
      }
      await relay.submitCode(code);
      await Promise.race([over, Bun.sleep(15_000)]);
      return { seen, token };
    };
    const good = await run("fake-code");
    expect(good.seen).toEqual([
      "https://claude.ai/oauth/authorize?code=true&client_id=fake-client&state=fake",
    ]);
    expect(good.token).toMatch(/^sk-ant-oat01-[0-9a-f]{44}$/);
    const bad = await run("nope");
    expect(bad.seen.at(-1)).toBe("fail: claude did not accept the code");
    expect(bad.token).toBe("");
    const started = Date.now();
    let leftovers = "";
    do {
      await Bun.sleep(100);
      leftovers = (await connection.exec("pgrep -f '[m]ain.ts setup-token' || true")).stdout.trim();
    } while (leftovers !== "" && Date.now() - started < 5000);
    expect(leftovers).toBe("");
  });

  test("measures the usage on the machine with the slot token in a private empty folder", async () => {
    await vault.write("acc3", TOKEN);
    expect(await vault.usage("acc3", ["bun", fakeMain])).toMatchObject({
      ok: true,
      info: { unifiedWindows: { five_hour: { utilization: 0.12 }, seven_day: { utilization: 0.04 } } },
    });
    const probeDir = `"$HOME/.local/state/apex-hub/${hubId}/probe"`;
    const folder = await connection.exec(`stat -c %a ${probeDir} && ls -A ${probeDir}`);
    expect(folder.stdout.trim()).toBe("700");
    await vault.write("acc3", TOKEN.replace("Zq9X", "DEAD"));
    expect(await vault.usage("acc3", ["bun", fakeMain])).toEqual({
      ok: false,
      error: "OAuth token has been revoked · Please run /login",
    });
    await vault.remove("acc3");
    await expect(vault.usage("acc3", ["bun", fakeMain])).rejects.toMatchObject({ code: "missing" });
  });

  test("the machine refuses a value that is not a token even if the hub's check is skipped", async () => {
    const result = await connection.exec(remoteCommand(SLOT_WRITE_SCRIPT, [hubId, "acc2"]), {
      stdin: "sk-ant-oat01-abc; touch /tmp/pwned",
    });
    expect(result.code).toBe(65);
    expect(await vault.has("acc2")).toBe(false);
  });
});
