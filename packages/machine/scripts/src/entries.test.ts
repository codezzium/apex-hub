import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENTRIES_SCRIPT, matchingEntries, parseEntries, splitQuery } from "./entries";

const shell = Bun.which("sh");
const made: string[] = [];

afterAll(() => {
  for (const dir of made) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const shellPath = (native: string): string =>
  native.replaceAll("\\", "/").replace(/^([A-Za-z]):\//, (_all, drive: string) => `/${drive.toLowerCase()}/`);

test("the script takes the folder and the part below it as arguments only", () => {
  expect(ENTRIES_SCRIPT.startsWith("p=$1\n")).toBe(true);
  expect(["\r", "[[", "$'"].filter((part) => ENTRIES_SCRIPT.includes(part))).toEqual([]);
});

test.skipIf(shell === null)("files and folders are listed below the folder of the session", () => {
  const home = mkdtempSync(join(tmpdir(), "apex-entries-"));
  made.push(home);
  mkdirSync(join(home, "shop", "src dir", "cart"), { recursive: true });
  for (const name of ["shop/.env", "shop/-n", "shop/ödeme.ts", "shop/src dir/total.ts"]) {
    writeFileSync(join(home, name), "x");
  }
  const list = (path: string, below: string) => {
    const result = Bun.spawnSync([shell ?? "sh", "-c", ENTRIES_SCRIPT, "apex", path, below], {
      env: { ...process.env, HOME: shellPath(home) },
    });
    return parseEntries(result.stdout.toString())
      ?.map(({ name, folder }) => `${name}${folder ? "/" : ""}`)
      .sort();
  };
  expect(list("~/shop", "")).toEqual(["-n", ".env", "src dir/", "ödeme.ts"]);
  expect(list(`${shellPath(home)}/shop`, "src dir/")).toEqual(["cart/", "total.ts"]);
  expect([list("~/shop", "nope/"), list("~/nope", "")]).toEqual([[], []]);
});

test("a query is split at its last slash and never leaves the folder", () => {
  expect(splitQuery("src/ca")).toEqual({ folder: "src/", rest: "ca" });
  expect(splitQuery("read")).toEqual({ folder: "", rest: "read" });
  expect(splitQuery("src/")).toEqual({ folder: "src/", rest: "" });
  expect(["/etc/pa", "../x", "src/../../x", "a/.."].map(splitQuery)).toEqual([
    null,
    null,
    null,
    { folder: "a/", rest: ".." },
  ]);
});

test("names that begin with the letters come first, folders before files, hidden ones only when asked for", () => {
  const entries = ["cart.ts", "Cart/", "discart.ts", ".cartrc", "main.ts"].map((name) => ({
    name: name.replace("/", ""),
    folder: name.endsWith("/"),
  }));
  expect(matchingEntries(entries, "src/", "cart")).toEqual(["src/Cart/", "src/cart.ts", "src/discart.ts"]);
  expect(matchingEntries(entries, "", ".c")).toEqual([".cartrc"]);
  expect(matchingEntries(entries, "", "")).toEqual(["Cart/", "cart.ts", "discart.ts", "main.ts"]);
  const many = Array.from({ length: 40 }, (_, at) => ({ name: `f${at}`, folder: false }));
  expect(matchingEntries(many, "", "f")).toHaveLength(15);
});

test("an answer that was cut off or is something else is no list", () => {
  expect(parseEntries("nothing")).toBeNull();
  expect(parseEntries(["/apex-entries", "fa", "fb"].join("\0"))).toBeNull();
  expect(parseEntries(["motd", "/apex-entries", "fa/b", "d", "dok", "/end", "x"].join("\0"))).toEqual([
    { name: "ok", folder: true },
  ]);
});

test("a machine cannot make the hub sort more names than the list may hold", () => {
  const names = Array.from({ length: 200_000 }, (_, at) => `f${at}`);
  const entries = parseEntries(["/apex-entries", ...names, "/end", ""].join("\0"));
  expect(entries).toHaveLength(3000);
});
