import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remoteCommand } from "./quote";
import {
  SETUP_TOKEN_SCRIPT,
  SLOT_CHECK_SCRIPT,
  SLOT_IDENTIFY_SCRIPT,
  SLOT_READ_SCRIPT,
  SLOT_REMOVE_SCRIPT,
  SLOT_USAGE_SCRIPT,
  SLOT_WRITE_SCRIPT,
  slotPath,
  USAGE_PROBE_ARGS,
  VAULT_EXIT,
} from "./vault";

const shell = Bun.which("sh");

const ALL = [
  SLOT_WRITE_SCRIPT,
  SLOT_READ_SCRIPT,
  SLOT_CHECK_SCRIPT,
  SLOT_REMOVE_SCRIPT,
  SLOT_IDENTIFY_SCRIPT,
  SLOT_USAGE_SCRIPT,
];

describe("vault scripts", () => {
  test("check both ids before touching the home folder and stay POSIX", () => {
    for (const script of ALL) {
      const firstUse = script.indexOf('s="$HOME');
      expect(script.indexOf("case $1 in")).toBeLessThan(firstUse);
      expect(script.indexOf("case $" + "{2:-} in")).toBeLessThan(firstUse);
      expect(script).toContain("umask 077");
      expect(script).not.toContain("\r");
      expect(script).not.toContain("[[");
      expect(script).not.toContain("$'");
    }
  });

  test("the token only travels on stdin and lands in a private file by rename", () => {
    expect(SLOT_WRITE_SCRIPT).toContain("t=$(cat)");
    expect(SLOT_WRITE_SCRIPT).toContain('chmod 700 -- "$s"');
    expect(SLOT_WRITE_SCRIPT).toContain('chmod 600 -- "$f.tmp" && mv -f -- "$f.tmp" "$f"');
    expect(SLOT_IDENTIFY_SCRIPT).toContain('CLAUDE_CODE_OAUTH_TOKEN=$(cat -- "$f")');
    expect(SLOT_IDENTIFY_SCRIPT).toContain("unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN");
    expect(slotPath("hub1", "a1")).toBe("~/.local/state/apex-hub/hub1/slots/a1");
    expect(SLOT_IDENTIFY_SCRIPT).toContain('PATH="$HOME/.local/bin:$PATH"');
    expect(SETUP_TOKEN_SCRIPT).toContain('PATH="$HOME/.local/bin:$PATH"');
  });

  test.skipIf(shell === null)("removing says removed only when the file is gone", async () => {
    const home = await mkdtemp(join(tmpdir(), "apex-vault-"));
    try {
      const slots = join(home, ".local/state/apex-hub/hub1/slots");
      const remove = () => {
        const { exitCode, stdout } = Bun.spawnSync(
          [shell ?? "sh", "-c", SLOT_REMOVE_SCRIPT, "apex", "hub1", "a1"],
          {
            env: { ...process.env, HOME: home.replaceAll("\\", "/") },
          },
        );
        return [exitCode, stdout.toString().trim()];
      };
      await mkdir(join(slots, "a1"), { recursive: true });
      await writeFile(join(slots, "a1", "x"), "");
      expect(remove()).toEqual([VAULT_EXIT.setupFailed, ""]);
      await rm(join(slots, "a1"), { recursive: true });
      await writeFile(join(slots, "a1"), "token");
      expect([remove(), await readdir(slots)]).toEqual([[0, "removed"], []]);
      expect(remove()).toEqual([0, "removed"]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("the usage probe runs the old minimal haiku turn in a private empty folder with the slot token", () => {
    expect(USAGE_PROBE_ARGS).toEqual([
      "-p",
      "ok",
      "--model",
      "haiku",
      "--effort",
      "low",
      "--system-prompt",
      "Reply with OK.",
      "--tools",
      "",
      "--setting-sources",
      "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--max-turns",
      "1",
      "--output-format",
      "stream-json",
      "--verbose",
    ]);
    const lines = SLOT_USAGE_SCRIPT.split("\n");
    expect(lines.at(-1)).toBe(
      `exec "$@" '-p' 'ok' '--model' 'haiku' '--effort' 'low' '--system-prompt' 'Reply with OK.' '--tools' '' '--setting-sources' '' '--strict-mcp-config' '--disable-slash-commands' '--no-session-persistence' '--max-turns' '1' '--output-format' 'stream-json' '--verbose' </dev/null`,
    );
    expect(SLOT_USAGE_SCRIPT).toContain('w="$HOME/.local/state/apex-hub/$1/probe"');
    expect(SLOT_USAGE_SCRIPT).toContain('mkdir -p -- "$w" && chmod 700 -- "$w" && cd -- "$w" || exit 66');
    expect(SLOT_USAGE_SCRIPT).toContain("unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN");
    expect(SLOT_USAGE_SCRIPT).toContain(
      'CLAUDE_CODE_OAUTH_TOKEN=$(cat -- "$f"); export CLAUDE_CODE_OAUTH_TOKEN',
    );
    expect(SLOT_USAGE_SCRIPT.indexOf('w="$HOME')).toBeLessThan(SLOT_USAGE_SCRIPT.indexOf("shift 2"));
    expect(SLOT_USAGE_SCRIPT.indexOf('[ -s "$f" ] || exit 67')).toBeLessThan(
      SLOT_USAGE_SCRIPT.indexOf("mkdir"),
    );
    const found = SLOT_USAGE_SCRIPT.indexOf('command -v "$1" >/dev/null 2>&1 || exit 68');
    expect(found).toBeGreaterThan(SLOT_USAGE_SCRIPT.indexOf("export PATH"));
    expect(found).toBeLessThan(SLOT_USAGE_SCRIPT.indexOf("CLAUDE_CODE_OAUTH_TOKEN="));
    const command = remoteCommand(SLOT_USAGE_SCRIPT, ["hub1", "acc1", "bun", "/opt/claude it's"]);
    expect(command).toStartWith("sh -c '");
    expect(command).toEndWith(` apex 'hub1' 'acc1' 'bun' '/opt/claude it'\\''s'`);
    expect(command).toContain(`'\\''Reply with OK.'\\'' '\\''--tools'\\'' '\\'''\\''`);
  });
});
