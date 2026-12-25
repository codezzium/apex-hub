import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hopKey, MachineConnection, type PinnedKey } from "@apex-hub/machine-ssh";
import { HubError } from "@apex-hub/protocol";
import { removeFromMachine, saveOnMachine } from "./machine";

interface TestEnv {
  readonly configPath: string;
  readonly identityFile: string;
  readonly marker: string;
  readonly pins: Readonly<Record<string, readonly PinnedKey[]>>;
}

const envPath = process.env.APEX_SSH_TEST_ENV;
const env: TestEnv | null = envPath === undefined ? null : JSON.parse(await readFile(envPath, "utf8"));
const LONG = 60_000;
const MB = 1024 * 1024;
const ID = "1a2b3c4d-0000-4000-8000-000000000001";

describe.skipIf(env === null)("attachments over a real sshd", () => {
  const e = env as TestEnv;
  const base = `/tmp/apex attachments ş ${randomBytes(4).toString("hex")}`;
  let connection: MachineConnection;
  let dir = "";

  const sh = async (script: string): Promise<string> => (await connection.exec(script)).stdout.trim();

  const save = async (
    cwd: string,
    data: Uint8Array,
    check: () => void = () => undefined,
    name = "Şubat raporu.pdf",
    signal = new AbortController().signal,
  ): Promise<string> => {
    const path = join(dir, randomBytes(4).toString("hex"));
    await writeFile(path, data);
    const source = Bun.file(path).stream();
    return saveOnMachine(
      connection,
      {
        cwd,
        sessionId: "s_1",
        id: ID,
        name,
        size: data.length,
        source,
        who: { machine: "box", user: "dev" },
      },
      check,
      30_000,
      signal,
    );
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "apex-files-"));
    connection = new MachineConnection({
      alias: "m1",
      configPath: e.configPath,
      identityFile: e.identityFile,
      pins: (hop) => e.pins[hopKey(hop)] ?? [],
    });
    await connection.exec(`mkdir -p '${base}/a' '${base}/b' '${base}/c' && chmod 500 '${base}/c'`);
  });

  afterAll(async () => {
    await connection.exec(`chmod -R u+rwX '${base}'; rm -rf '${base}'`).catch(() => undefined);
    await connection.close();
    await rm(dir, { recursive: true, force: true });
    await appendFile(e.marker, "server-attachments\n");
  });

  test(
    "50 MB goes from the hub's disk to the project folder unchanged, once, and goes away with the session",
    async () => {
      const data = randomBytes(50 * MB);
      const path = await save(`${base}/a`, data);
      expect(path).toBe(`${base}/a/.tmp/apex-hub/s_1/1a2b3c4d-Şubat-raporu.pdf`);
      expect((await sh(`sha256sum < '${path}'`)).split(" ")[0]).toBe(
        createHash("sha256").update(data).digest("hex"),
      );
      expect(await save(`${base}/a`, data)).toBe(path);
      expect(await sh(`ls -A '${base}/a/.tmp/apex-hub/s_1'`)).toBe("1a2b3c4d-Şubat-raporu.pdf");
      expect(await removeFromMachine(connection, `${base}/a`, "s_1")).toBe("done");
      expect(await removeFromMachine(connection, `${base}/a`, "s_1")).toBe("done");
      expect(await sh(`ls -A '${base}/a/.tmp/apex-hub'`)).toBe(".gitignore");
    },
    LONG,
  );

  test(
    "a refusal in the middle leaves no file and no part behind",
    async () => {
      let pieces = 0;
      const refused = save(`${base}/b`, randomBytes(4 * MB), () => {
        pieces += 1;
        if (pieces > 20) {
          throw new HubError("forbidden", "your access to this machine was removed");
        }
      });
      await expect(refused).rejects.toThrow("your access to this machine was removed");
      expect(await sh(`find '${base}/b/.tmp/apex-hub/s_1' -type f | wc -l`)).toBe("0");
    },
    LONG,
  );

  test(
    "a save cut by a dropped message ends soon and leaves no part and no half file, wherever it was",
    async () => {
      await connection.exec(`mkdir -p '${base}/e'`);
      const size = 20 * MB;
      const last = size / (64 * 1024);
      for (const pieces of [0, 1, 40, 160, last]) {
        const drop = new AbortController();
        let asked = -1;
        const cut = save(
          `${base}/e`,
          randomBytes(size),
          () => {
            asked += 1;
            if (asked === pieces) {
              setTimeout(() => drop.abort(new HubError("conflict", "dropped")), 1);
            }
          },
          `kesilen-${pieces}.bin`,
          drop.signal,
        );
        const outcome = await cut.then(
          () => "saved",
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
        const from = Date.now();
        expect(outcome).toBe(pieces === last && outcome === "saved" ? "saved" : "dropped");
        expect(await sh(`ls -A '${base}/e/.tmp/apex-hub/s_1' 2>/dev/null | grep -c '^[.]part' || true`)).toBe(
          "0",
        );
        expect(await sh(`find '${base}/e' -name '*-kesilen-*' -size -${size}c | wc -l`)).toBe("0");
        if (pieces !== last) {
          expect(await sh(`find '${base}/e' -name '*-kesilen-${pieces}.bin' | wc -l`)).toBe("0");
        }
        expect(await sh("pgrep -fc '[a]pex-files' || true")).toBe("0");
        expect(Date.now() - from).toBeLessThan(5000);
      }
    },
    LONG,
  );

  test(
    "a folder that cannot be written and a missing folder say so",
    async () => {
      const outcome = async (cwd: string): Promise<string> =>
        save(cwd, randomBytes(MB)).then(
          () => "ok",
          (error: unknown) => (error instanceof HubError ? `${error.code} ${error.message}` : String(error)),
        );
      expect(await outcome(`${base}/c`)).toBe(
        "conflict Şubat raporu.pdf: .tmp/apex-hub in the project folder cannot be written on this machine",
      );
      expect(await outcome(`${base}/d`)).toStartWith(
        "conflict Şubat raporu.pdf: the project folder is missing",
      );
    },
    LONG,
  );
});
