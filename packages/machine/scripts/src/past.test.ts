import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { copyFile, link, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isProjectOf,
  type PastRecords,
  parsePast,
  parseRecordPlace,
  pastCommand,
  projectOf,
  recordPlaceCommand,
  type WholeStep,
  wholeRecordCommand,
  wholeRecordReader,
} from "./past";

const idOf = (n: number): string => `0f0e0d0c-1111-4222-8333-${String(n).padStart(12, "0")}`;
const NOW = Math.floor(Date.now() / 1000);
const LONG = "uzun-ad".repeat(12);

const posix = (path: string): string =>
  path.replace(/^([A-Za-z]):/, (_all, drive: string) => `/${drive.toLowerCase()}`).replaceAll("\\", "/");

let home = "";
let root = "";

const run = async (command: string): Promise<string> => {
  const script = join(home, "command.sh");
  await writeFile(script, command);
  const { HOME: _home, CLAUDE_CONFIG_DIR: _config, ...env } = process.env;
  const shell = Bun.spawn(["bash", posix(script)], {
    env: { ...env, HOME: root },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(shell.stdout).text(),
    new Response(shell.stderr).text(),
    shell.exited,
  ]);
  expect(stderr).toBe("");
  return stdout;
};

const writtenAs = (project: string): string =>
  process.platform === "win32" ? project.replace(/^-([a-z])-/, (_all, drive) => `${drive}--`) : project;

const record = async (
  project: string,
  id: string,
  lines: readonly object[],
  quietFor: number,
): Promise<void> => {
  const path = join(home, ".claude", "projects", writtenAs(project));
  await mkdir(path, { recursive: true });
  const file = join(path, `${id}.jsonl`);
  await writeFile(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  await utimes(file, NOW - quietFor, NOW - quietFor);
};

const said = (cwd: string, text = "hello"): object => ({
  parentUuid: null,
  isSidechain: false,
  type: "user",
  message: { role: "user", content: text },
  uuid: idOf(900),
  timestamp: "2026-12-26T02:00:00.000Z",
  cwd,
});

const listed = async (folder: string | null): Promise<PastRecords> => {
  const past = parsePast(await run(pastCommand(folder)));
  if (past === null || past === "missing") {
    throw new Error(`no list: ${past}`);
  }
  return past;
};

const shop = (): string => `${root}/projects/shop`;
const picture = {
  type: "image",
  source: { type: "base64", media_type: "image/png", data: "iVBOR".repeat(9000) },
};
const talk = (cwd: string): readonly object[] => [
  said(cwd, 'say "data":"kept"'),
  {
    ...said(cwd),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [picture] }] },
    toolUseResult: { file: { base64: "iVBOR".repeat(9000), type: "image/png" } },
  },
  {
    ...said(cwd),
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "thinking", thinking: "hm", signature: "Er".repeat(900) }],
    },
  },
];

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "apex-past-"));
  root = posix(home);
  for (const folder of [
    "projects/shop",
    "projects/ödeme ışığı 🎈",
    `projects/${LONG}/${LONG}/${LONG}`,
    "empty",
  ]) {
    await mkdir(join(home, folder), { recursive: true });
  }
  await record(
    projectOf(shop()),
    idOf(1),
    [
      { type: "mode", mode: "default" },
      said(shop()),
      { type: "custom-title", customTitle: "an old name" },
      { type: "ai-title", aiTitle: "made up by Claude" },
      { type: "custom-title", customTitle: 'ödeme "planı" \\ 1' },
      { type: "last-prompt", lastPrompt: "go on\nplease" },
    ],
    3600,
  );
  await record(
    projectOf(shop()),
    idOf(2),
    [
      said(`${root}/old place`),
      { type: "ai-title", aiTitle: "moved here" },
      { type: "user", text: `{"type":"custom-title","customTitle":"typed"}` },
    ],
    60,
  );
  await record(projectOf(shop()), idOf(3), [{ type: "mode", mode: "default" }], 30);
  await record(projectOf(shop()), "agent-1", [said(shop())], 10);
  await record(
    projectOf(`${root}/projects/ödeme ışığı 🎈`),
    idOf(4),
    [said(`${root}/projects/ödeme ışığı 🎈`)],
    120,
  );
  await record(
    `${projectOf(`${root}/projects/${LONG}/${LONG}/${LONG}`).slice(0, -1)}a1b2c3`,
    idOf(5),
    [said(`${root}/projects/${LONG}/${LONG}/${LONG}`)],
    240,
  );
  const api = `${root}/projects/api`;
  await record(
    projectOf(api),
    idOf(7),
    [
      { type: "file-history-snapshot" },
      ...talk(api),
      { ...said(api), isSidechain: true },
      { type: "ai-title", aiTitle: "t" },
    ],
    500,
  );
  await record("-another-place", idOf(7), [said("/another/place", "a copy")], 400);
});

afterAll(() => rm(home, { recursive: true, force: true }));

describe("the conversations Claude keeps on the machine", () => {
  test("gives those of one folder, the newest first, with their last title and message", async () => {
    const { here, total, records } = await listed("~/projects/shop");
    expect([here, total]).toEqual([shop(), 3]);
    expect(records.map(({ id }) => id)).toEqual([idOf(3), idOf(2), idOf(1)]);
    expect(records[0]).toMatchObject({ startedIn: null, title: "", asked: "" });
    expect(records[1]).toMatchObject({ startedIn: `${root}/old place`, title: "moved here", asked: "" });
    expect(records[2]).toMatchObject({
      project: projectOf(shop()),
      startedIn: shop(),
      title: 'ödeme "planı" \\ 1',
      asked: "go on\nplease",
    });
    expect(records[2]?.quietMs).toBeGreaterThanOrEqual(3_600_000);
    expect(records[2]?.quietMs).toBeLessThan(3_700_000);
    expect(records[2]?.bytes).toBeGreaterThan(100);
  });

  test("finds a folder whose name Claude writes in another way", async () => {
    for (const [folder, id] of [
      ["~/projects/ödeme ışığı 🎈", idOf(4)],
      [`${root}/projects/${LONG}/${LONG}/${LONG}`, idOf(5)],
    ] as const) {
      const { here, records } = await listed(folder);
      expect(records.map((found) => found.id)).toEqual([id]);
      expect(isProjectOf(records[0]?.project ?? "", here)).toBe(true);
    }
    expect(isProjectOf(projectOf(shop()), `${root}/projects`)).toBe(false);
  });

  test("gives those of every folder when no folder is asked for", async () => {
    const { here, total, records } = await listed(null);
    expect([here, total]).toEqual(["", 7]);
    expect(records.map(({ id }) => id)).toEqual([3, 2, 4, 5, 7, 7, 1].map(idOf));
  });

  test("tells an empty folder from a missing one", async () => {
    expect(await listed("~/empty")).toEqual({ here: `${root}/empty`, total: 0, records: [] });
    expect(parsePast(await run(pastCommand("~/nowhere")))).toBe("missing");
    expect(parsePast("bash: warning\n")).toBeNull();
  });
});

const whole = async (id: string, folder: string): Promise<readonly WholeStep[]> => {
  const step = wholeRecordReader();
  const lines = `a greeting\n${await run(wholeRecordCommand(id, folder))}`.split("\n");
  return lines.flatMap((line) => step(line) ?? []);
};

describe("a machine with Windows", () => {
  test("folders and records have the names its shell gives them", () => {
    const stdout = [
      "/apex-past",
      "here /d/Oyunlar/game",
      "now 100",
      "count 1",
      `40 9 ./D--Oyunlar-game/${idOf(1)}.jsonl`,
      "/folders",
      `./D--Oyunlar-game/${idOf(1)}.jsonl:"cwd":"d:\\\\Oyunlar\\\\game"`,
      "/marks",
      "/end",
      "",
    ].join("\n");
    const past = parsePast(stdout);
    const [found] = past === null || past === "missing" ? [] : past.records;
    expect(found).toMatchObject({ project: "-d-Oyunlar-game", startedIn: "d:\\Oyunlar\\game" });
    expect(isProjectOf(found?.project ?? "", "/d/Oyunlar/game")).toBe(true);
  });
});

describe("one whole conversation", () => {
  test("comes with its messages and title, without pictures and signatures", async () => {
    const [first, ...rest] = await whole(idOf(7), `${root}/projects/api`);
    expect(first).toMatchObject({ kind: "found" });
    expect(rest.at(-1)).toEqual({ kind: "end" });
    const lines = rest.flatMap((step) => (step.kind === "line" ? [JSON.parse(step.text)] : []));
    expect(lines).toHaveLength(4);
    expect(lines[0]).toEqual(talk(`${root}/projects/api`)[0]);
    expect(lines[1].message.content[0].content[0].source.data).toBe("");
    expect(lines[1].toolUseResult.file).toEqual({ base64: "", type: "image/png" });
    expect(lines[2].message.content[0]).toEqual({ type: "thinking", thinking: "hm", signature: "" });
    expect(lines[3]).toEqual({ type: "ai-title", aiTitle: "t" });
  });

  test("is not there under another folder", async () => {
    expect(await whole(idOf(1), `${root}/empty`)).toEqual([{ kind: "none" }, { kind: "end" }]);
    expect(() => wholeRecordCommand("../x", shop())).toThrow();
    expect(() => wholeRecordCommand(idOf(1), "~/x")).toThrow();
  });
});

describe("a record that is named in more than one folder", () => {
  const place = async (id: string, folder: string) =>
    parseRecordPlace(await run(recordPlaceCommand(id, folder)));
  const fileIn = (folder: string, id: string): string =>
    join(home, ".claude", "projects", writtenAs(projectOf(folder)), `${id}.jsonl`);
  const [from, to] = ["/d/Oyunlar/village", "/d/Oyunlar/train"];

  afterEach(async () => {
    for (const folder of [from, to]) {
      await rm(join(fileIn(folder, idOf(61)), ".."), { recursive: true, force: true });
    }
  });

  test("may go on where it is the newest, also as a second name of the same file", async () => {
    const [linked, copied] = [idOf(61), idOf(62)];
    for (const id of [linked, copied]) {
      await record(projectOf(from), id, [said(from)], 600);
    }
    await mkdir(join(fileIn(to, linked), ".."), { recursive: true });
    await link(fileIn(from, linked), fileIn(to, linked));
    await copyFile(fileIn(from, copied), fileIn(to, copied));
    await utimes(fileIn(to, copied), NOW - 600, NOW - 600);
    expect([await place(copied, to), await place(copied, from)]).toEqual(["newest", "newest"]);
    await utimes(fileIn(to, copied), NOW - 60, NOW - 60);
    expect([await place(linked, to), await place(linked, from)]).toEqual(["newest", "newest"]);
    expect([await place(copied, to), await place(copied, from)]).toEqual(["newest", "older"]);
    expect(await place(linked, "/d/Oyunlar/other")).toBe("none");
    expect(await place(idOf(63), to)).toBe("none");
  });

  test("an answer that is cut off tells nothing", () => {
    expect(parseRecordPlace("a greeting\n\n/apex-place older\n")).toBe("older");
    expect(["", "/apex-place ol", "/apex-place other\n"].map(parseRecordPlace)).toEqual([null, null, null]);
    expect(() => recordPlaceCommand("../x", to)).toThrow();
    expect(() => recordPlaceCommand(idOf(1), "~/x")).toThrow();
  });
});
