import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..").replaceAll("\\", "/");
const DOCKER_DIR = `${ROOT}/tools/terminal-lab/docker`;
const IMAGE = "apex-terminal-lab:1";
const BOX = process.env.APEX_LAB_BOX ?? "apex-terminal-lab";
const CACHE = "apex-hub-test-bun-cache";
const SKIP = ["./node_modules", "*/node_modules", "./tmp", "./.git"];

export interface Said {
  readonly code: number;
  readonly out: string;
}

export async function docker(words: readonly string[], input?: Uint8Array | string): Promise<Said> {
  const child = Bun.spawn(["docker", ...words], {
    stdin: input === undefined ? "ignore" : Buffer.from(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out: `${out}${err}` };
}

async function must(words: readonly string[], input?: Uint8Array | string): Promise<string> {
  const { code, out } = await docker(words, input);
  if (code !== 0) {
    throw new Error(`docker ${words.slice(0, 3).join(" ")} failed (${code}): ${out.slice(-2000)}`);
  }
  return out;
}

export async function up(): Promise<void> {
  if ((await docker(["image", "inspect", IMAGE])).code !== 0) {
    console.log("building the lab image; this takes a few minutes the first time");
    await must(["build", "-q", "-t", IMAGE, DOCKER_DIR]);
  }
  const state = await docker(["inspect", "-f", "{{.State.Running}}", BOX]);
  if (state.out.trim() !== "true") {
    await docker(["rm", "-f", BOX]);
    await must([
      "run",
      "-d",
      "--name",
      BOX,
      "--init",
      "--shm-size",
      "1g",
      "--cap-add",
      "NET_ADMIN",
      "-v",
      `${CACHE}:/root/.bun/install/cache`,
      IMAGE,
    ]);
    await inside(
      "set -e; install -d -m 700 /data/ssh; ssh-keygen -q -t ed25519 -N '' -C apex-lab -f /data/ssh/id_ed25519; install -o dev -g dev -m 600 /data/ssh/id_ed25519.pub /home/dev/.ssh/authorized_keys",
    );
  }
}

export async function sync(): Promise<void> {
  const pack = Bun.spawn(["tar", ...SKIP.map((path) => `--exclude=${path}`), "-cf", "-", "."], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "ignore",
  });
  const bytes = new Uint8Array(await new Response(pack.stdout).arrayBuffer());
  await must(
    [
      "exec",
      "-i",
      BOX,
      "sh",
      "-c",
      "set -e; mkdir -p /work; cd /work; find . -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +; tar -xf -; bun install --frozen-lockfile >/tmp/install.log 2>&1 || { cat /tmp/install.log; exit 1; }",
    ],
    bytes,
  );
}

export const inside = (script: string, user = "root"): Promise<string> =>
  must(["exec", "-u", user, BOX, "sh", "-c", script]);

export async function run(words: readonly string[], env: readonly string[] = []): Promise<number> {
  const child = Bun.spawn(
    ["docker", "exec", ...env.flatMap((pair) => ["-e", pair]), "-w", "/work", BOX, ...words],
    { stdin: "ignore", stdout: "inherit", stderr: "inherit" },
  );
  return child.exited;
}

if (import.meta.main) {
  const [task = "up", ...rest] = process.argv.slice(2);
  if (task === "down") {
    await docker(["rm", "-f", BOX]);
  } else {
    await up();
    if (task === "sync" || task === "run") {
      await sync();
    }
    if (task === "run" || task === "again") {
      process.exit(await run(rest));
    }
  }
}
