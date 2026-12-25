import { describe, expect, test } from "bun:test";
import { type OfferPlace, offersOf, type PermissionUpdate, suggestedUpdates } from "./offers";

const rule = (
  ruleContent: string,
  destination: OfferPlace = "localSettings",
  toolName = "Bash",
): PermissionUpdate => ({
  type: "addRules",
  rules: [{ toolName, ruleContent }],
  behavior: "allow",
  destination,
});
const edits: PermissionUpdate = { type: "setMode", mode: "acceptEdits", destination: "session" };
const ask = (permission_suggestions: unknown, more: object = {}) => ({
  subtype: "can_use_tool",
  tool_name: "Bash",
  permission_suggestions,
  ...more,
});

describe("what claude offers to keep", () => {
  test("rules, folders and the mode for edits are read as they were sent, with where they are kept", () => {
    const folder: PermissionUpdate = {
      type: "addDirectories",
      directories: ["/var/log"],
      destination: "session",
    };
    const updates = suggestedUpdates(
      ask([rule("npm pkg *"), rule("//etc/**", "session", "Read"), edits, folder]),
    );
    expect(updates).toEqual([rule("npm pkg *"), rule("//etc/**", "session", "Read"), edits, folder]);
    expect(offersOf(updates)).toEqual([
      { type: "rule", text: "npm pkg *", place: "localSettings" },
      { type: "rule", text: "Read(//etc/**)", place: "session" },
      { type: "edits", place: "session" },
      { type: "folder", text: "/var/log", place: "session" },
    ]);
  });

  test("a rule that covers every use of a tool is told apart from one that names a command", () => {
    const whole = (ruleContent?: string): PermissionUpdate => ({
      type: "addRules",
      rules: [ruleContent === undefined ? { toolName: "Bash" } : { toolName: "Bash", ruleContent }],
      behavior: "allow",
      destination: "session",
    });
    for (const content of [undefined, "*", ":*"]) {
      expect(offersOf([whole(content)])).toEqual([{ type: "tool", text: "Bash", place: "session" }]);
    }
    expect(offersOf([whole("bash *")])).toEqual([{ type: "rule", text: "bash *", place: "session" }]);
  });

  test("a whole tool is offered by its name", () => {
    const updates = suggestedUpdates(
      ask([
        {
          type: "addRules",
          rules: [{ toolName: "mcp__docs__search" }],
          behavior: "allow",
          destination: "userSettings",
        },
      ]),
    );
    expect(offersOf(updates)).toEqual([{ type: "tool", text: "mcp__docs__search", place: "userSettings" }]);
  });

  test("nothing is offered when claude says so, or when one part could not be shown as it is", () => {
    const none: readonly unknown[] = [
      null,
      ask(undefined),
      ask([]),
      ask("npm"),
      ask([rule("npm *")], { suppress_always_allow_rule: true }),
      ask([rule("npm *")], { auto_mode_unchecked: true }),
      ask([rule("npm *")], { requires_user_interaction: true }),
      ask([rule("npm *")], { matched_ask_rule: { source: "projectSettings", tool_name: "Bash" } }),
      ask([rule("npm \u3164*")]),
      ask([rule("npm \u2800*")]),
      ask([rule("npm\ufe0f *")]),
      ask([rule("npm *"), { type: "setMode", mode: "bypassPermissions", destination: "session" }]),
      ask([rule("npm *"), { type: "removeRules", rules: [], behavior: "deny", destination: "session" }]),
      ask([{ ...rule("npm *"), behavior: "deny" }]),
      ask([{ ...rule("npm *"), destination: "cliArg" }]),
      ask([{ ...rule("npm *"), rules: [] }]),
      ask([rule("npm \u202e* mr")]),
      ask([rule("npm \u001b[8m*")]),
      ask([rule("x".repeat(401))]),
      ask(Array.from({ length: 21 }, () => rule("npm *"))),
      ask([{ type: "addDirectories", directories: [], destination: "session" }]),
      ask([{ type: "addDirectories", directories: ["/a", 7], destination: "session" }]),
    ];
    expect(none.map((request) => suggestedUpdates(request))).toEqual(none.map(() => []));
  });
});
