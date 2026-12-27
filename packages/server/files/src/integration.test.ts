import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { hopKey, MachineConnection, type PinnedKey } from "@apex-hub/machine-ssh";
import { HubError } from "@apex-hub/protocol";
import type { PartOf } from "@apex-hub/server-kernel";
import { beginning, openFile } from "./reader";

interface TestEnv {
  readonly configPath: string;
  readonly identityFile: string;
  readonly marker: string;
  readonly pins: Readonly<Record<string, readonly PinnedKey[]>>;
}

const envPath = process.env.APEX_SSH_TEST_ENV;
const env: TestEnv | null = envPath === undefined ? null : JSON.parse(await readFile(envPath, "utf8"));
const LONG = 60_000;
const WHO = { machine: "box", user: "dev" };

describe.skipIf(env === null)("files read over a real sshd", () => {
  const e = env as TestEnv;
  const base = `/tmp/apex files ş ${randomBytes(4).toString("hex")}`;
  let connection: MachineConnection;

  const sh = async (script: string): Promise<string> => (await connection.exec(script)).stdout.trim();
  const open = (path: string, part?: PartOf, cwd = base) =>
    openFile(connection, { cwd, path, who: WHO }, part);
  const problemOf = (path: string): Promise<string | undefined> =>
    open(path).then(
      () => "accepted",
      (error: unknown) => (error instanceof HubError ? error.detail?.problem : String(error)),
    );

  beforeAll(async () => {
    connection = new MachineConnection({
      alias: "m1",
      configPath: e.configPath,
      identityFile: e.identityFile,
      pins: (hop) => e.pins[hopKey(hop)] ?? [],
    });
    await sh(
      `mkdir -p '${base}/arka uç/views' '${base}/a' '${base}/b' && cd '${base}' && dd if=/dev/urandom of='büyük dosya.bin' bs=1M count=40 2>/dev/null && printf 'x' >>'büyük dosya.bin' && echo tek >'arka uç/views/makine.py' && echo 1 >a/ayar.py && echo 2 >b/ayar.py && echo gizli >kapalı.txt && chmod 000 kapalı.txt && mkfifo boru && ln -s 'büyük dosya.bin' kısayol`,
    );
  });

  afterAll(async () => {
    await connection.exec(`rm -rf '${base}'`).catch(() => undefined);
    await connection.close();
    await appendFile(e.marker, "server-files\n");
  });

  test(
    "41 MB comes unchanged through a link, and only its beginning when that is all that is wanted",
    async () => {
      const [wanted = ""] = (await sh(`sha256sum '${base}/büyük dosya.bin'`)).split(" ");
      const file = await open("kısayol");
      expect([file.size, file.path]).toEqual([40 * 1024 * 1024 + 1, `${base}/kısayol`]);
      const hash = createHash("sha256");
      for (let part = await file.read(); part !== null; part = await file.read()) {
        hash.update(part);
      }
      expect(hash.digest("hex")).toBe(wanted);
      const some = await open("büyük dosya.bin", beginning(1000));
      let size = 0;
      for (let part = await some.read(); part !== null; part = await some.read()) {
        size += part.byteLength;
      }
      expect(size).toBe(1000);
      const from = 33_333_333;
      const [tail = ""] = (await sh(`tail -c +${from + 1} '${base}/büyük dosya.bin' | sha256sum`)).split(" ");
      const later = await open("büyük dosya.bin", (whole) => ({ start: from, end: whole }));
      expect([later.start, later.end]).toEqual([from, file.size]);
      const rest = createHash("sha256");
      for (let part = await later.read(); part !== null; part = await later.read()) {
        rest.update(part);
      }
      expect(rest.digest("hex")).toBe(tail);
    },
    LONG,
  );

  test(
    "names are found from the folder of the session, and what cannot be read says why",
    async () => {
      const found = await open("views/makine.py");
      expect(found.path).toBe(`${base}/arka uç/views/makine.py`);
      found.close();
      expect(await problemOf("ayar.py")).toBe("file_several");
      expect(await problemOf("yok.md")).toBe("file_not_there");
      expect(await problemOf("a")).toBe("file_is_folder");
      expect(await problemOf("boru")).toBe("file_not_plain");
      expect(await problemOf("kapalı.txt")).toBe("file_denied");
      const home = await open("~/.ssh/authorized_keys", beginning(0), "/");
      expect(home.path.endsWith("/.ssh/authorized_keys")).toBe(true);
      home.close();
    },
    LONG,
  );

  test(
    "nothing keeps running on the machine after a reader leaves in the middle",
    async () => {
      const file = await open("büyük dosya.bin");
      await file.read();
      file.close();
      await Bun.sleep(1500);
      expect(await sh("ps -eo args | grep -c '[a]pex-file' || true")).toBe("0");
      expect(connection.sessionCount).toBe(0);
    },
    LONG,
  );
});
