import { expect, test } from "bun:test";
import { recoverText } from "./recover";

test("a made link is shown as a path and says what it changes", () => {
  const text = recoverText({ ok: true, username: "ayse", link: "abc" });
  expect(text).toContain("One-time link for ayse, good for 3 days:\n\n  /setup#abc\n");
  expect(text).toContain("Until then nothing changes;");
});

test("a missing hub and Windows get the Docker command, a refusal only its reason", () => {
  const command = "exec hub bun apps/cli/src/main.ts admin recover";
  expect(recoverText({ ok: false, reason: "no-hub", message: "no hub" })).toContain(command);
  expect(recoverText({ ok: false, reason: "unsupported", message: "not here" })).toContain(command);
  expect(recoverText({ ok: false, reason: "refused", message: "no such name" })).toBe("no such name");
});
