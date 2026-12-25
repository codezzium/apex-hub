import { describe, expect, test } from "bun:test";
import {
  CLONE_SCRIPT,
  CLONES_SCRIPT,
  cloneTarget,
  DISMISS_CLONE_SCRIPT,
  GENERATE_KEY_SCRIPT,
  GITHUB_SCRIPT,
  KEYS_SCRIPT,
  parseClones,
  parseGithub,
  parseKeys,
  REMOVE_KEY_SCRIPT,
  UPLOAD_KEY_SCRIPT,
} from "./workbench";

const SCRIPTS = [
  KEYS_SCRIPT,
  UPLOAD_KEY_SCRIPT,
  GENERATE_KEY_SCRIPT,
  REMOVE_KEY_SCRIPT,
  GITHUB_SCRIPT,
  CLONE_SCRIPT,
  CLONES_SCRIPT,
  DISMISS_CLONE_SCRIPT,
];

describe("machine tools", () => {
  test.skipIf(Bun.which("sh") === null)("the scripts parse as shell", () => {
    for (const script of SCRIPTS) {
      const checked = Bun.spawnSync(["sh", "-n"], { stdin: new TextEncoder().encode(script) });
      expect(checked.stderr.toString()).toBe("");
      expect(checked.exitCode).toBe(0);
    }
  });

  test("a private key travels on stdin and GitHub's host keys are pinned before any use", () => {
    expect(UPLOAD_KEY_SCRIPT).toContain('cat > "$tmp"');
    expect(UPLOAD_KEY_SCRIPT).toContain("ssh-keygen -y -P ''");
    for (const script of [UPLOAD_KEY_SCRIPT, GENERATE_KEY_SCRIPT, GITHUB_SCRIPT, CLONE_SCRIPT]) {
      expect(script).toContain(
        "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl",
      );
    }
    expect(GITHUB_SCRIPT).toContain("StrictHostKeyChecking=yes");
  });

  test("keys, the GitHub answer and clones are read from the machine's lines", () => {
    expect(
      parseKeys(
        "apex\nid_ed25519\t1\t256 SHA256:abc ayse@apex-hub ev (ED25519)\tssh-ed25519 AAAA ayse@apex-hub ev\nid_rsa\t1\t\t\n",
      ),
    ).toEqual([
      {
        name: "id_ed25519",
        private: true,
        type: "ED25519",
        bits: 256,
        fingerprint: "SHA256:abc",
        comment: "ayse@apex-hub ev",
        publicKey: "ssh-ed25519 AAAA ayse@apex-hub ev",
      },
      {
        name: "id_rsa",
        private: true,
        type: null,
        bits: null,
        fingerprint: null,
        comment: null,
        publicKey: null,
      },
    ]);
    expect(
      parseGithub(
        "apex\nHi ayse! You've successfully authenticated, but GitHub does not provide shell access.\n",
      ),
    ).toMatchObject({
      state: "ok",
      user: "ayse",
    });
    expect(parseGithub("apex\ngit@github.com: Permission denied (publickey).\n")?.state).toBe("denied");
    expect(parseGithub("apex\nssh: connect to host github.com port 22: Connection timed out\n")?.state).toBe(
      "unreachable",
    );
    expect(
      parseClones("apex\nrepo\tdone\tgit@github.com:a/repo.git\tdone.\nbad\tweird\tx\ty\n", "box"),
    ).toEqual([{ folder: "repo", state: "done", url: "git@github.com:a/repo.git", last: "done." }]);
  });

  test("a clone that failed gets a reason of its own", () => {
    const why = (last: string): unknown => {
      const [found] = parseClones(`apex\nrepo\tfailed\tx\t${last}\n`, "box") ?? [];
      return found?.reason;
    };
    expect(why("git@github.com: Permission denied (publickey).")).toEqual({
      problem: "clone_key_unknown",
      params: { machine: "box" },
    });
    expect(why("fatal: could not read Username for 'https://github.com': terminal prompts disabled")).toEqual(
      { problem: "clone_no_repo" },
    );
    expect(why("ERROR: Repository not found.")).toEqual({ problem: "clone_no_repo" });
    expect(why("fatal: unable to access 'https://x/y/': Could not resolve host: x")).toEqual({
      problem: "clone_no_host",
      params: { machine: "box" },
    });
    expect(why("error: RPC failed")).toEqual({
      problem: "clone_failed",
      params: { detail: "error: RPC failed" },
    });
    expect(why("")).toBeUndefined();
  });

  test("clone addresses and folders are checked before anything runs", () => {
    expect(cloneTarget("git@github.com:ayse/repo.git", undefined)).toEqual({
      url: "git@github.com:ayse/repo.git",
      folder: "repo",
    });
    expect(cloneTarget(" https://github.com/octocat/Hello-World/ ", "")).toEqual({
      url: "https://github.com/octocat/Hello-World/",
      folder: "Hello-World",
    });
    expect(cloneTarget("https://gitlab.example.com/team/app.git", "work")).toEqual({
      url: "https://gitlab.example.com/team/app.git",
      folder: "work",
    });
    expect(() => cloneTarget("--upload-pack=touch /tmp/x", undefined)).toThrow("give a git address");
    expect(() => cloneTarget("file:///etc", undefined)).toThrow("give a git address");
    expect(() => cloneTarget("git@github.com:ayse/repo.git", "../up")).toThrow("folder name");
    expect(() => cloneTarget("git@github.com:ayse/repo.git", "-rf")).toThrow("folder name");
  });
});
