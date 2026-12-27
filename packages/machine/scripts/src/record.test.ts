import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRecord, RECORD_SCRIPT } from "./record";

const ID = "0f0e0d0c-1111-4222-8333-444455556666";
const homes: string[] = [];
const NOW = Math.floor(Date.now() / 1000);

afterEach(async () => {
  for (const home of homes.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

const posix = (path: string): string =>
  path.replace(/^([A-Za-z]):/, (_all, drive: string) => `/${drive.toLowerCase()}`).replaceAll("\\", "/");

const read = async (
  lines: readonly string[] | null,
  most = 1_000_000,
  quietFor = 0,
  id = ID,
  glance: readonly string[] = [],
) => {
  const home = await mkdtemp(join(tmpdir(), "apex-record-"));
  homes.push(home);
  if (lines !== null) {
    for (const folder of ["-home-dev-old", "-home-dev-it's here"]) {
      const path = join(home, ".claude", "projects", folder);
      await mkdir(path, { recursive: true });
      const old = folder.endsWith("old");
      await writeFile(
        join(path, `${ID}.jsonl`),
        old ? '{"parentUuid":null,"old":1}\n' : `${lines.join("\n")}\n`,
      );
      const at = NOW - (old ? 86_400 : quietFor);
      await utimes(join(path, `${ID}.jsonl`), at, at);
    }
  }
  const { HOME: _home, CLAUDE_CONFIG_DIR: _config, ...env } = process.env;
  const run = Bun.spawn(["bash", "-c", RECORD_SCRIPT, "apex", id, String(most), ...glance], {
    env: { ...env, HOME: posix(home) },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  expect(stderr).toBe("");
  return parseRecord(stdout);
};

const line = (uuid: string, more: string): string =>
  `{"parentUuid":"p-${uuid}","isSidechain":false,${more},"uuid":"${uuid}","timestamp":"2026-12-26T02:00:00.000Z","cwd":"/x"}`;

describe("the record Claude keeps on the machine", () => {
  test("gives the newest file's messages and leaves the rest of the file out", async () => {
    const said = line(
      "a1",
      '"type":"user","message":{"role":"user","content":"say \\"uuid\\" & \\\\n $HOME"}',
    );
    const record = await read([
      '{"type":"last-prompt","leafUuid":"a1"}',
      said,
      '{"parentUuid":"x","isSidechain":true,"type":"assistant","uuid":"b1"}',
      '{"type":"data-flow-records","text":"{\\"parentUuid\\":1}"}',
    ]);
    expect(record).toMatchObject({ lines: [said] });
  });

  test("keeps only the place of an attachment, but all of a message sent while Claude worked", async () => {
    const queued = line("c2", '"attachment":{"type":"queued_command","prompt":"hi"},"type":"attachment"');
    const record = await read([
      line(
        "c1",
        `"attachment":{"type":"skill_listing","text":"${"x".repeat(5000)}","uuid":"dd","timestamp":"no"},"type":"attachment"`,
      ),
      queued,
    ]);
    expect(record === null || record === "none" ? null : record.lines).toEqual([
      '{"parentUuid":"p-c1","isSidechain":false,"type":"attachment","uuid":"c1","timestamp":"2026-12-26T02:00:00.000Z"}',
      queued,
    ]);
  });

  test("cuts a long record from its beginning and says how long it was quiet", async () => {
    const lines = Array.from({ length: 50 }, (_, n) =>
      line(`e${n}`, `"type":"user","n":"${"y".repeat(200)}"`),
    );
    const record = await read(lines, 2000, 3600);
    if (record === null || record === "none") {
      throw new Error("no record");
    }
    expect(record.lines.at(-1)).toBe(lines.at(-1) ?? "");
    expect(record.lines.join("\n").length).toBeLessThanOrEqual(2000);
    expect(Math.floor(record.quietMinutes / 10)).toBe(6);
  });

  test("tells a missing record from an answer that was cut off", async () => {
    expect(await read(null)).toBe("none");
    expect(await read([line("f1", '"type":"user"')], 1000, 0, "../../etc/passwd")).toBe("none");
    expect(parseRecord("/apex-record\nfound 3 5-6\n{}")).toBeNull();
    expect(parseRecord("")).toBeNull();
  });

  test("a glance reads only the end, and nothing at all when the file is the same", async () => {
    const lines = Array.from({ length: 50 }, (_, n) =>
      line(`e${n}`, `"type":"user","n":"${"y".repeat(200)}"`),
    );
    const end = await read(lines, 1_000_000, 60, ID, ["-", "1000"]);
    if (end === null || end === "none") {
      throw new Error("no record");
    }
    expect(end.lines.at(-1)).toBe(lines.at(-1) ?? "");
    expect(end.lines.length).toBeLessThan(5);
    const same = await read(lines, 1_000_000, 60, ID, [end.stamp, "1000"]);
    expect(same).toMatchObject({ lines: [] });
  });
});
