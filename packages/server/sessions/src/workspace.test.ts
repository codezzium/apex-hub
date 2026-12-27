import { describe, expect, test } from "bun:test";
import { refuse, WorkspaceSchema, type Worktree } from "@apex-hub/protocol";
import { readWorkspace } from "./workspace";

const NONE: Worktree = { git: false, branch: null, files: [], more: 0, inner: [] };
const tree = (branch: string, some: Partial<Worktree> = {}): Worktree => ({
  ...NONE,
  git: true,
  branch,
  ...some,
});
const slow = () => refuse("git_slow", { machine: "dev box" });

async function read(trees: Readonly<Record<string, Worktree | Error>>, more = 0) {
  const names = Object.keys(trees).filter((name) => name !== "");
  const asked: string[] = [];
  let running = 0;
  let most = 0;
  const workspace = await readWorkspace("projects", {
    repos: async () => ({ names, more }),
    tree: async (name) => {
      asked.push(name);
      running += 1;
      most = Math.max(most, running);
      await Bun.sleep(2);
      running -= 1;
      const found = trees[name] ?? NONE;
      if (found instanceof Error) {
        throw found;
      }
      return found;
    },
  });
  expect(WorkspaceSchema.parse(workspace)).toEqual(workspace);
  return { ...workspace, asked, most };
}

const shown = ({ repos }: Awaited<ReturnType<typeof read>>) =>
  repos.map(({ name, branch, problem }) => [name, branch, problem?.problem ?? null]);

describe("the repositories of a folder", () => {
  test("a folder without git shows those right below it, in their order", async () => {
    const found = await read({ "": NONE, api: tree("main"), shop: tree("six"), web: tree("dev") }, 3);
    expect(shown(found)).toEqual([
      ["api", "main", null],
      ["shop", "six", null],
      ["web", "dev", null],
    ]);
    expect([found.folder, found.more]).toEqual(["projects", 3]);
  });

  test("a folder with git comes first, and names only the inner ones that are not listed", async () => {
    const found = await read({ "": tree("main", { inner: ["api", "lib/theme"] }), api: tree("dev") });
    expect(shown(found)).toEqual([
      ["", "main", null],
      ["api", "dev", null],
    ]);
    expect(found.repos[0]?.inner).toEqual(["lib/theme"]);
  });

  test("one that cannot be read says why and does not take the others with it", async () => {
    const found = await read({ "": NONE, api: slow(), old: NONE, web: tree("dev") });
    expect(shown(found)).toEqual([
      ["api", null, "git_slow"],
      ["web", "dev", null],
    ]);
    expect(shown(await read({ "": slow(), web: tree("dev") }))).toEqual([
      ["", null, "git_slow"],
      ["web", "dev", null],
    ]);
  });

  test("with nothing below, why the folder cannot be read is the answer", async () => {
    expect(await read({ "": slow() }).catch((error) => error.detail.problem)).toBe("git_slow");
    expect(shown(await read({ "": NONE }))).toEqual([]);
  });

  test("a machine that is gone is the answer, whichever repository noticed", async () => {
    const gone = refuse("machine_lost", { machine: "dev box" });
    expect(await read({ "": NONE, api: gone, web: tree("dev") }).catch((error) => error.detail.problem)).toBe(
      "machine_lost",
    );
  });

  test("four are read at once, each of them one time", async () => {
    const names = Array.from({ length: 20 }, (_, index) => `r${index}`);
    const found = await read({ "": NONE, ...Object.fromEntries(names.map((name) => [name, tree(name)])) });
    expect(found.most).toBeLessThanOrEqual(5);
    expect(found.asked.toSorted()).toEqual(["", ...names].toSorted());
    expect(found.repos.map(({ branch }) => branch)).toEqual(names);
  });
});
