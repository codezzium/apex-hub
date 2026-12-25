import { describe, expect, test } from "bun:test";
import { parseArgs } from "./args";

describe("parseArgs", () => {
  test("knows serve and help", () => {
    expect(parseArgs(["serve"])).toEqual({ kind: "serve" });
    for (const argv of [[], ["help"], ["--help"], ["-h"]]) {
      expect(parseArgs(argv)).toEqual({ kind: "help" });
    }
  });

  test("knows admin recover, with and without a name", () => {
    expect(parseArgs(["admin", "recover"])).toEqual({ kind: "recover", username: undefined });
    expect(parseArgs(["admin", "recover", "ayse"])).toEqual({ kind: "recover", username: "ayse" });
  });

  test("rejects unknown commands and extra arguments", () => {
    expect(parseArgs(["start"])).toEqual({ kind: "error", message: 'unknown command "start"' });
    expect(parseArgs(["serve", "--port"])).toEqual({
      kind: "error",
      message: 'unexpected argument "--port"',
    });
    expect(parseArgs(["admin"])).toEqual({ kind: "error", message: "admin needs a command" });
    expect(parseArgs(["admin", "remove"])).toEqual({
      kind: "error",
      message: 'unknown command "admin remove"',
    });
    for (const argv of [
      ["admin", "recover", "--force"],
      ["admin", "recover", "ayse", "--force"],
    ]) {
      expect(parseArgs(argv)).toEqual({ kind: "error", message: 'unexpected argument "--force"' });
    }
    expect(parseArgs(["help", "x"])).toEqual({ kind: "error", message: "help takes no arguments" });
  });
});
