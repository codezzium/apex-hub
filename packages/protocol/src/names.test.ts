import { describe, expect, test } from "bun:test";
import { isLocalName, isModuleId, OP_NAME_PATTERN, qualify, splitTopic } from "./names";

describe("names", () => {
  test("module ids are lower case words joined by single dashes", () => {
    for (const ok of ["fixture", "server-runs", "a1", "x-2"]) {
      expect(isModuleId(ok)).toBe(true);
    }
    for (const bad of ["", "Fixture", "1abc", "a--b", "a-", "-a", "a_b", "a.b", "ı"]) {
      expect(isModuleId(bad)).toBe(false);
    }
  });

  test("local names are dotted camel case segments", () => {
    for (const ok of ["echo", "items.add", "machines.pinHostKey"]) {
      expect(isLocalName(ok)).toBe(true);
    }
    for (const bad of ["", "Echo", "items.", ".items", "items..add", "items-add", "a b"]) {
      expect(isLocalName(bad)).toBe(false);
    }
  });

  test("qualify prefixes the module id and validates both parts", () => {
    expect(qualify("fixture", "items.add")).toBe("fixture.items.add");
    expect(OP_NAME_PATTERN.test(qualify("server-x", "go"))).toBe(true);
    expect(() => qualify("Bad", "x")).toThrow('invalid module id "Bad"');
    expect(() => qualify("fixture", "Bad")).toThrow('invalid name "Bad" in module "fixture"');
  });

  test("topics split into family and key", () => {
    expect(splitTopic("sidebar")).toEqual({ family: "sidebar", key: null });
    expect(splitTopic("s:s_01JABC")).toEqual({ family: "s", key: "s_01JABC" });
    expect(splitTopic("fixture.items:abc-1")).toEqual({ family: "fixture.items", key: "abc-1" });
    for (const bad of ["", "S:x", "s:", "s:a/b", "s:a:b", `s:${"x".repeat(129)}`, "fixture..items"]) {
      expect(splitTopic(bad)).toBeNull();
    }
  });
});
