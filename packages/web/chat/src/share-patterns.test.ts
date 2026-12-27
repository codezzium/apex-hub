import { describe, expect, test } from "bun:test";
import { asRegex, firstPatterns } from "./share-patterns";

describe("the patterns the dialog begins with", () => {
  test("cover the pages beside this one and what they load", () => {
    expect(
      firstPatterns("/tr/games/crates/", [
        { path: "/tr/games/crates/", folder: false, part: "page" },
        { path: "/play/crates/", folder: true, part: "frame" },
        { path: "/static/css/", folder: true, part: "asset" },
        { path: "/api/best", folder: false, part: "data" },
        { path: "/play/shared.json", folder: false, part: "data" },
      ]),
    ).toEqual(["/tr/games/*", "/play/*", "/static/css/*", "/api/best"]);
  });

  test("never begin with the whole site", () => {
    expect(firstPatterns("/", [])).toEqual(["/"]);
    expect(firstPatterns("/about", [])).toEqual(["/about"]);
    expect(firstPatterns("/docs/a", [])).toEqual(["/docs/*"]);
  });

  test("keep their meaning as a regular expression", () => {
    expect(asRegex("/a.b/(x)/*")).toBe("/a\\.b/\\(x\\)/.*");
  });
});
