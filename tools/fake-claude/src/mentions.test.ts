import { describe, expect, test } from "bun:test";
import { fakeFileSuggestions } from "./mentions";

const found = (query: string): string[] => fakeFileSuggestions(query).suggestions.map(({ path }) => path);
const nameOf = (path: string): string => path.split("/").filter(Boolean).at(-1) ?? "";

describe("the files the fake Claude suggests", () => {
  test("nothing typed gives the top folder, folders with their slash", () => {
    const answer: Record<string, unknown> = fakeFileSuggestions("");
    expect(answer.cwd).toBe("/home/dev/projects/shop");
    expect(found("")).toEqual([
      ".env.example",
      ".gitignore",
      "docs/",
      "package.json",
      "packages/",
      "public/",
      "README.md",
      "scripts/",
      "src/",
      "tests/",
      "tsconfig.json",
    ]);
  });

  test("names that hold the query come first, then paths that hold its letters in order", () => {
    const paths = found("total");
    expect(paths.slice(0, 2)).toEqual(["src/cart/total.test.ts", "src/cart/total.ts"]);
    expect(paths.length).toBeGreaterThan(2);
    expect(paths.slice(2).filter((path) => nameOf(path).includes("total"))).toEqual([]);
    expect(found("srcidx")).toEqual([
      "src/index.ts",
      "packages/warehouse/src/index.ts",
      "packages/@shop/ui/src/index.ts",
    ]);
    expect(found("ui").slice(0, 8)).toEqual([
      "packages/@shop/ui/",
      "packages/@shop/ui/package.json",
      "packages/@shop/ui/src/",
      "packages/@shop/ui/src/button.tsx",
      "packages/@shop/ui/src/dialog.tsx",
      "packages/@shop/ui/src/index.ts",
      "public/",
      "public/favicon.svg",
    ]);
    expect(found("warehouse").slice(0, 3).map(nameOf)).toEqual([
      "warehouse",
      "how-many-parcels-left-the-warehouse-and-how-many-came-back.test.ts",
      "package.json",
    ]);
    expect(found("READme")[0]).toBe("README.md");
    expect(found("xqz")).toEqual([]);
  });

  test("at most 15 come back, and a folder still shows everything that lies in it", () => {
    expect(["s", "e", "src/"].map((query) => found(query).length)).toEqual([15, 15, 15]);
    expect(found("src/").slice(0, 10)).toEqual([
      "src/",
      "src/app.tsx",
      "src/cart/",
      "src/config.ts",
      "src/index.ts",
      "src/money.ts",
      "src/orders/",
      "src/products/",
      "src/routes.ts",
      "src/styles.css",
    ]);
    expect(found("packages/@shop/").slice(0, 2)).toEqual(["packages/@shop/", "packages/@shop/ui/"]);
  });

  test("the paths a list has trouble with are there: spaces, Turkish letters, an @ inside, a very long one", () => {
    expect(found("hours")[0]).toBe("docs/opening hours.md");
    expect(found("koşul")).toEqual(["docs/iade-koşulları.md"]);
    expect(found("dialog")[0]).toBe("packages/@shop/ui/src/dialog.tsx");
    const [longest = ""] = found("came-back.test");
    expect(longest.length).toBe(200);
  });
});
