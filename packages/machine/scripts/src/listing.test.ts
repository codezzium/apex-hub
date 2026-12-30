import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ListingsSchema } from "../../../protocol/src/explorer";
import { LISTING_SCRIPT, type Listing, parseListings } from "./listing";

const shell = Bun.which("sh");
const git = Bun.which("git");
const linux = process.platform === "linux";
const made: string[] = [];

afterAll(() => {
  for (const dir of made) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function temporary(): string {
  const dir = mkdtempSync(join(tmpdir(), "apex-listing-"));
  made.push(dir);
  return dir;
}

const shellPath = (native: string): string =>
  native.replaceAll("\\", "/").replace(/^([A-Za-z]):\//, (_all, drive: string) => `/${drive.toLowerCase()}/`);

function list(folder: string, ...below: string[]): readonly Listing[] | "missing" | null {
  const result = Bun.spawnSync([shell ?? "sh", "-c", LISTING_SCRIPT, "apex", folder, ...below], {
    env: { ...process.env, HOME: shellPath(tmpdir()) },
  });
  const found = parseListings(result.stdout.toString());
  if (Array.isArray(found)) {
    expect(ListingsSchema.parse({ folders: found })).toEqual({ folders: found });
  }
  return found;
}

const shown = (found: ReturnType<typeof list>): unknown =>
  Array.isArray(found)
    ? found.map(({ folder, state, entries, more }: Listing) => [
        folder,
        state,
        entries
          .map(
            ({ name, kind, link, ignored }) =>
              `${name}${kind === "folder" ? "/" : kind === "other" ? "?" : ""}${link ? "@" : ""}${ignored ? "~" : ""}`,
          )
          .join(" "),
        more,
      ])
    : found;

const answer = (...fields: string[]): string => ["", "/apex-listing", ...fields, "/end", ""].join("\0");

test("what the machine sends is sorted, folders first, and a cut list says how much is left", () => {
  const stdout = answer(
    ...["ok", "/in", "", "ok", "f:b10.ts", "f:b9.ts", "d:src", "dl:App", "f:.env", "/more", "3", "./b9.ts"],
    ...["/in", "src", "gone", "/more", "0"],
  );
  expect(shown(parseListings(`motd\n${stdout}`))).toEqual([
    ["", "ok", "App/@ src/ .env b9.ts~ b10.ts", 3],
    ["src", "gone", "", 0],
  ]);
});

test("an answer that is not whole is refused", () => {
  const whole = answer("ok", "/in", "", "ok", "f:a", "/more", "0");
  expect(parseListings(whole.replace("/end", ""))).toBeNull();
  expect(parseListings(whole.replace("/more", ""))).toBeNull();
  expect(parseListings(answer("missing"))).toBe("missing");
  expect(parseListings("bash: no")).toBeNull();
});

describe.skipIf(shell === null)("on a machine", () => {
  test("folders are listed below the folder of the session, hidden files too, and nothing is run", () => {
    const top = temporary();
    mkdirSync(join(top, "src dir", "cart"), { recursive: true });
    mkdirSync(join(top, ".git"));
    for (const name of ["-n", ".env", ":odd", "ödeme.ts", ".DS_Store", "src dir/total $(id).ts"]) {
      if (name !== ":odd" || linux) {
        writeFileSync(join(top, name), "x");
      }
    }
    expect(shown(list(shellPath(top), "", "src dir", "src dir/cart", "nope"))).toEqual([
      ["", "ok", linux ? "src dir/ -n :odd .env ödeme.ts" : "src dir/ -n .env ödeme.ts", 0],
      ["src dir", "ok", "cart/ total $(id).ts", 0],
      ["src dir/cart", "ok", "", 0],
      ["nope", "gone", "", 0],
    ]);
    expect(list(`${shellPath(top)}/none`, "")).toBe("missing");
  });

  test("a folder with more entries than are sent says how many are left out", () => {
    const top = temporary();
    for (let at = 0; at < 2003; at++) {
      writeFileSync(join(top, `f${at}`), "");
    }
    const [found] = list(shellPath(top), "") as readonly Listing[];
    expect([found?.entries.length, found?.more]).toEqual([2000, 3]);
  }, 30_000);

  test.skipIf(!linux)(
    "links say that they are links, and a link to nowhere is neither file nor folder",
    () => {
      const top = temporary();
      mkdirSync(join(top, "real"));
      symlinkSync("real", join(top, "to-folder"));
      symlinkSync("nowhere", join(top, "to-nothing"));
      expect(shown(list(top, ""))).toEqual([["", "ok", "real/ to-folder/@ to-nothing?@", 0]]);
    },
  );

  test.skipIf(git === null)(
    "what git ignores is marked, in a repository right below too",
    () => {
      const top = temporary();
      const repo = join(top, "api");
      mkdirSync(join(repo, "node_modules", "left-pad"), { recursive: true });
      mkdirSync(join(repo, "src"));
      writeFileSync(join(repo, ".gitignore"), "node_modules/\n*.log\n");
      for (const name of ["app.log", "src/app.log", "src/app.ts", "kept.log"]) {
        writeFileSync(join(repo, name), "x");
      }
      for (const args of [
        ["init", "-q"],
        ["add", "-f", "kept.log"],
      ]) {
        expect(Bun.spawnSync([git ?? "git", ...args], { cwd: repo }).exitCode).toBe(0);
      }
      expect(shown(list(shellPath(top), "", "api", "api/src", "api/node_modules"))).toEqual([
        ["", "ok", "api/", 0],
        ["api", "ok", "node_modules/~ src/ .gitignore app.log~ kept.log", 0],
        ["api/src", "ok", "app.log~ app.ts", 0],
        ["api/node_modules", "ok", "left-pad/~", 0],
      ]);
    },
    30_000,
  );
});
