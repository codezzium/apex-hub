import { expect, test } from "bun:test";
import { isOldClaude, LEAST_CLAUDE, readClaudeVersion } from "./version";

test("reads the version from what claude --version prints", () => {
  expect(readClaudeVersion("2.1.353 (Claude Code)\n")).toBe("2.1.353");
  expect(readClaudeVersion("welcome to box\n2.1.353-beta.2 (Claude Code)")).toBe("2.1.353-beta.2");
  for (const text of ["", "claude: not found", "1.2", "1.2.3.4", "1.2.3;rm", `${"9".repeat(300)}.1.2`]) {
    expect(readClaudeVersion(text)).toBeNull();
  }
});

test("a huge answer costs no more than a small one", () => {
  const started = performance.now();
  expect(readClaudeVersion("1".repeat(4 * 1024 * 1024))).toBeNull();
  expect(performance.now() - started).toBeLessThan(50);
});

test("a version below the lowest one is old, an unreadable one is not judged", () => {
  expect(isOldClaude("1.0.30")).toBe(true);
  expect(isOldClaude("2.0.0")).toBe(true);
  expect(isOldClaude("2.1.142")).toBe(true);
  expect(isOldClaude(LEAST_CLAUDE)).toBe(false);
  expect(isOldClaude("2.1.353-beta.2")).toBe(false);
  expect(isOldClaude("2.2.0")).toBe(false);
  expect(isOldClaude("3.0.0")).toBe(false);
  expect(isOldClaude("latest")).toBe(false);
});
