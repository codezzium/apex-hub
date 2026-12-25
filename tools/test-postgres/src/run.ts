import { readdir } from "node:fs/promises";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");
const COMPOSE = resolve(import.meta.dir, "../compose.yaml");
const DIRECT = process.env.APEX_TEST_DB_DIRECT_PORT ?? "55433";
const POOLED = process.env.APEX_TEST_DB_POOLED_PORT ?? "56433";
const env = {
  ...process.env,
  APEX_TEST_DB_PASSWORD: "only-for-tests",
  APEX_TEST_DB_DIRECT_PORT: DIRECT,
  APEX_TEST_DB_POOLED_PORT: POOLED,
};

async function compose(...args: string[]): Promise<void> {
  const child = Bun.spawn(["docker", "compose", "-f", COMPOSE, ...args], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (code !== 0) {
    throw new Error(`docker compose ${args[0]} failed: ${stderr.trim().slice(-2000)}`);
  }
}

interface Part {
  readonly name: string;
  readonly port: string;
  readonly files: readonly string[];
}

async function run(part: Part): Promise<boolean> {
  const started = Date.now();
  const child = Bun.spawn(["bun", "test", ...part.files], {
    cwd: ROOT,
    env: { ...env, APEX_TEST_DB_HOST: "127.0.0.1", APEX_TEST_DB_PORT: part.port },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const lines = `${stdout}\n${stderr}`.split("\n");
  const summary = lines.filter((line) => /^\s*\d+ (pass|fail|skip)$/.test(line)).map((line) => line.trim());
  console.log(
    `${code === 0 ? "ok  " : "FAIL"} ${part.name}: ${summary.join(", ")} (${Math.round((Date.now() - started) / 1000)} s)`,
  );
  if (code !== 0) {
    console.log(lines.filter((line) => !line.startsWith("(pass)")).join("\n"));
  }
  return code === 0;
}

const server = (await readdir(resolve(ROOT, "apps/server/src")))
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => `./apps/server/src/${name}`);
const LANES = 4;
const parts: Part[] = [
  { name: "store, direct", port: DIRECT, files: ["./packages/server/store", "./packages/server/journal"] },
  {
    name: "store, through pgbouncer",
    port: POOLED,
    files: ["./packages/server/store", "./packages/server/journal"],
  },
  ...Array.from({ length: LANES }, (_, lane) => ({
    name: `server ${lane + 1}/${LANES}, through pgbouncer`,
    port: POOLED,
    files: server.filter((_file, index) => index % LANES === lane),
  })),
];

let ok = false;
try {
  await compose("up", "-d", "--wait");
  ok = (await Promise.all(parts.map(run))).every(Boolean);
} finally {
  await compose("down", "--volumes");
}
process.exit(ok ? 0 : 1);
