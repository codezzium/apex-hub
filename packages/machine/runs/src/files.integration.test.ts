import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import {
  FILE_EXIT,
  parseRecord,
  parseRemovedFiles,
  parseSavedFile,
  RECORD_BYTES,
  RECORD_SCRIPT,
  remoteCommand,
  removeFilesCommand,
  saveFileCommand,
  storedName,
} from "@apex-hub/machine-scripts";
import { hopKey, MachineConnection, type PinnedKey, type ProcessExit } from "@apex-hub/machine-ssh";

interface TestEnv {
  readonly configPath: string;
  readonly identityFile: string;
  readonly marker: string;
  readonly pins: Readonly<Record<string, readonly PinnedKey[]>>;
}

const envPath = process.env.APEX_SSH_TEST_ENV;
const env: TestEnv | null = envPath === undefined ? null : JSON.parse(await readFile(envPath, "utf8"));
const LONG = 60_000;
const SESSION = "s_deniz1";
const ID = "0a1b2c3d-1111-4111-8111-000000000001";
const tag = randomBytes(4).toString("hex");

describe.skipIf(env === null)("saving files over a real sshd", () => {
  const e = env as TestEnv;
  let connection: MachineConnection;
  const base = `/tmp/apex files ğ ${tag}`;
  const shared = `/dev/shm/apex-${tag}`;

  const sh = async (script: string): Promise<string> => {
    const result = await connection.exec(script);
    if (result.code !== 0) {
      throw new Error(`${script} ended with ${result.code}: ${result.stderr}`);
    }
    return result.stdout.trim();
  };

  const project = async (name: string): Promise<string> => {
    await sh(`mkdir -p '${base}/${name}'`);
    return `${base}/${name}`;
  };

  const save = async (
    cwd: string,
    name: string,
    data: Uint8Array,
    size = data.length,
  ): Promise<{ readonly exit: ProcessExit; readonly path: string | null }> => {
    let stdout = "";
    const process = await connection.stream(saveFileCommand({ cwd, sessionId: SESSION, name, size }), {
      onStdout: (chunk) => {
        stdout += Buffer.from(chunk).toString("utf8");
      },
    });
    try {
      for (let at = 0; at < data.length; at += 64 * 1024) {
        await process.write(data.subarray(at, at + 64 * 1024));
      }
    } catch {}
    process.end();
    return { exit: await process.done, path: parseSavedFile(stdout, { sessionId: SESSION, name }) };
  };

  beforeAll(async () => {
    connection = new MachineConnection({
      alias: "m1",
      configPath: e.configPath,
      identityFile: e.identityFile,
      pins: (hop) => e.pins[hopKey(hop)] ?? [],
    });
    await connection.connect();
  });

  afterAll(async () => {
    await connection
      .exec(`chmod -R u+rwX '${base}' '${shared}'; rm -rf '${base}' '${shared}'`)
      .catch(() => undefined);
    await connection.close();
    await appendFile(e.marker, "machine-files\n");
  });

  test(
    "a file of 8 MB arrives whole and private, in a folder with a space and a Turkish letter",
    async () => {
      const cwd = await project("ev işleri");
      const name = storedName(ID, "Çalışma Raporu ğüşıöç.pdf");
      const data = randomBytes(8 * 1024 * 1024);
      await sh(`chmod 750 '${cwd}'`);
      const { exit, path } = await save(cwd, name, data);
      expect(exit.code).toBe(0);
      expect(path).toBe(`${cwd}/.tmp/apex-hub/${SESSION}/${name}`);
      expect((await sh(`sha256sum < '${path}'`)).split(" ")[0]).toBe(
        createHash("sha256").update(data).digest("hex"),
      );
      expect(
        await sh(`cd '${cwd}' && stat -c %a . .tmp .tmp/apex-hub '.tmp/apex-hub/${SESSION}' '${path}'`),
      ).toBe(["750", "750", "750", "700", "600"].join("\n"));
      expect(await save(cwd, name, data)).toEqual({ exit, path });
      await save(cwd, "0a1b2c3d-b.txt", randomBytes(10));
      const some = await connection.exec(removeFilesCommand(cwd, SESSION, ["0a1b2c3d-b.txt"]));
      expect(parseRemovedFiles(some.stdout)).toBe("removed");
      expect(await sh(`ls -A '${cwd}/.tmp/apex-hub/${SESSION}'`)).toBe(name);
      const gone = await connection.exec(removeFilesCommand(cwd, SESSION));
      expect(parseRemovedFiles(gone.stdout)).toBe("removed");
      expect(await sh(`ls -A '${cwd}/.tmp/apex-hub'`)).toBe(".gitignore");
    },
    LONG,
  );

  test(
    "input that ends early, a killed channel and a lost link never leave a file under its name",
    async () => {
      const cwd = await project("cut");
      const folder = `${cwd}/.tmp/apex-hub/${SESSION}`;
      const partly = async (there: boolean): Promise<void> => {
        for (let tries = 0; tries < 200; tries += 1) {
          if (((await sh(`ls -A '${folder}'`)) !== "") === there) {
            return;
          }
          await Bun.sleep(25);
        }
        throw new Error(there ? "the transfer never began" : "a part of a file stayed");
      };
      const early = await save(cwd, "0a1b2c3d-a.bin", randomBytes(100_000), 200_000);
      expect(early).toMatchObject({ exit: { code: FILE_EXIT.cut }, path: null });
      expect(await sh(`ls -A '${folder}'`)).toBe("");
      const other = new MachineConnection({
        alias: "m1",
        configPath: e.configPath,
        identityFile: e.identityFile,
        pins: (hop) => e.pins[hopKey(hop)] ?? [],
      });
      const stopped = await other.stream(
        saveFileCommand({ cwd, sessionId: SESSION, name: "0a1b2c3d-b.bin", size: 200_000 }),
        {},
      );
      await stopped.write(randomBytes(100_000));
      await partly(true);
      await other.close();
      await partly(false);
      const killed = await connection.stream(
        saveFileCommand({ cwd, sessionId: SESSION, name: "0a1b2c3d-c.bin", size: 200_000 }),
        {},
      );
      await killed.write(randomBytes(100_000));
      await partly(true);
      await killed.kill();
      expect(await sh(`ls '${folder}'`)).toBe("");
    },
    LONG,
  );

  test(
    "a full disk, a read-only folder and a planted link are told apart",
    async () => {
      await sh(`mkdir -p '${shared}'`);
      const free = Number(await sh(`df -Pk '${shared}' | awk 'NR == 2 { print $4 }'`));
      await sh(`head -c ${(free - 1024) * 1024} /dev/zero > '${shared}/fill'`);
      const full = await save(shared, "0a1b2c3d-a.bin", randomBytes(3 * 1024 * 1024));
      expect(full).toMatchObject({ exit: { code: FILE_EXIT.diskFull }, path: null });
      expect(await sh(`ls -A '${shared}/.tmp/apex-hub/${SESSION}'`)).toBe("");
      await sh(`head -c 2000000 /dev/zero >> '${shared}/fill' 2>/dev/null || true`);
      expect((await save(shared, "0a1b2c3d-b.bin", randomBytes(9000))).exit.code).toBe(FILE_EXIT.diskFull);
      await sh(`rm '${shared}/fill'`);
      expect((await save(shared, "0a1b2c3d-b.bin", randomBytes(9000))).exit.code).toBe(0);

      const locked = await project("locked");
      await sh(`chmod 555 '${locked}'`);
      expect((await save(locked, "0a1b2c3d-a.bin", randomBytes(9))).exit.code).toBe(FILE_EXIT.readOnly);

      const planted = await project("planted");
      await sh(`mkdir '${planted}/.tmp' '${planted}/there' && ln -s ../there '${planted}/.tmp/apex-hub'`);
      expect((await save(planted, "0a1b2c3d-a.bin", randomBytes(9))).exit.code).toBe(FILE_EXIT.unsafe);
      expect((await connection.exec(removeFilesCommand(planted, SESSION))).code).toBe(FILE_EXIT.unsafe);
      expect(await sh(`ls -A '${planted}/there'`)).toBe("");
      expect((await save(`${base}/nowhere`, "0a1b2c3d-a.bin", randomBytes(9))).exit.code).toBe(
        FILE_EXIT.folderMissing,
      );
    },
    LONG,
  );

  test(
    "two tries for one file at the same time both end well",
    async () => {
      const cwd = await project("twice");
      const data = randomBytes(1024 * 1024);
      const tries = await Promise.all([0, 1, 2].map(() => save(cwd, "0a1b2c3d-a.bin", data)));
      expect(tries.map((one) => one.exit.code)).toEqual([0, 0, 0]);
      expect(new Set(tries.map((one) => one.path)).size).toBe(1);
      expect(await sh(`ls -A '${cwd}/.tmp/apex-hub/${SESSION}'`)).toBe("0a1b2c3d-a.bin");
    },
    LONG,
  );

  test(
    "the newest part of a long record of Claude comes over whole",
    async () => {
      const id = "0f0e0d0c-1111-4222-8333-444455556666";
      const folder = `${base}/claude ğ/projects/-home-dev`;
      await sh(`mkdir -p '${folder}'`);
      const text = "ğ".repeat(2000);
      const lines = Array.from(
        { length: 4000 },
        (_, index) =>
          `{"parentUuid":null,"isSidechain":false,"type":"user","n":${index + 1},"text":"${text}"}\n{"type":"data-flow-records","n":${index + 1}}\n`,
      ).join("");
      const writing = await connection.stream(`cat > '${folder}/${id}.jsonl'`, {});
      const data = Buffer.from(lines);
      for (let at = 0; at < data.length; at += 64 * 1024) {
        await writing.write(data.subarray(at, at + 64 * 1024));
      }
      writing.end();
      expect((await writing.done).code).toBe(0);
      const command = remoteCommand(RECORD_SCRIPT, [id, String(RECORD_BYTES)]);
      const { stdout } = await connection.exec(`export CLAUDE_CONFIG_DIR='${base}/claude ğ'; ${command}`, {
        timeoutMs: LONG,
        maxOutputBytes: RECORD_BYTES + 64 * 1024,
      });
      const record = parseRecord(stdout);
      if (record === null || record === "none") {
        throw new Error(`no record: ${stdout.slice(0, 200)}`);
      }
      const numbers = record.lines.slice(1).map((line) => JSON.parse(line).n);
      expect(numbers.at(-1)).toBe(4000);
      expect(numbers.length).toBeGreaterThan(2900);
      expect(numbers).toEqual(numbers.map((_n, index) => 4000 - numbers.length + 1 + index));
      expect(Buffer.byteLength(stdout)).toBeLessThan(RECORD_BYTES + 100);
    },
    LONG,
  );
});
