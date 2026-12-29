import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..").replaceAll("\\", "/");
const DOCKER_DIR = `${ROOT}/tools/test-sshd/docker`;
const PREFIX = process.env.APEX_TEST_PREFIX ?? "apex-hub-test";
const NET = `${PREFIX}-net`;
const INNER = `${PREFIX}-inner`;
const HUB = `${PREFIX}-hub`;
const M1 = `${PREFIX}-m1`;
const M2 = `${PREFIX}-m2`;
const JUMP = `${PREFIX}-jump`;
const MACHINE_IMAGE = `${PREFIX}-machine:2`;
const HUB_IMAGE = `${PREFIX}-hub:1`;
const CACHE_VOLUME = `${PREFIX}-bun-cache`;
const MARKER = "/tmp/apex-ssh-integration-ran";
const REQUIRED_SUITES = [
  "machine-ssh",
  "machine-runs",
  "machine-files",
  "machine-vault",
  "machine-terminals",
  "server-runs",
  "server-attachments",
  "server-files",
  "server-terminals",
  "server-control",
];

interface Result {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function docker(args: readonly string[], input?: string, allowFail = false): Promise<Result> {
  const child = Bun.spawn(["docker", ...args], {
    stdin: input === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (input !== undefined && child.stdin !== undefined) {
    child.stdin.write(input);
    await child.stdin.end();
  }
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0 && !allowFail) {
    const detail = `${stdout.trim().slice(-2000)}\n${stderr.trim().slice(-2000)}`.trim();
    throw new Error(`docker ${args.slice(0, 3).join(" ")} failed (${code}): ${detail}`);
  }
  return { code, stdout, stderr };
}

async function inHub(script: string, input?: string): Promise<string> {
  return (await docker(["exec", "-i", HUB, "sh", "-c", script], input)).stdout;
}

async function cleanup(): Promise<void> {
  await docker(["rm", "-f", HUB, M1, M2, JUMP], undefined, true);
  await docker(["network", "rm", INNER, NET], undefined, true);
}

const KEY_TYPES: Readonly<Record<string, string>> = {
  ED25519: "ssh-ed25519",
  ECDSA: "ecdsa-sha2-nistp256",
  RSA: "ssh-rsa",
};

interface Pin {
  readonly type: string;
  readonly fingerprint: string;
}

async function hostKeys(container: string): Promise<{ pins: Pin[]; lines: string[] }> {
  for (let i = 0; i < 100; i++) {
    const ready = await docker(
      ["exec", container, "test", "-s", "/etc/ssh/ssh_host_ed25519_key.pub"],
      undefined,
      true,
    );
    if (ready.code === 0) {
      break;
    }
    await Bun.sleep(100);
  }
  const listing = await docker([
    "exec",
    container,
    "sh",
    "-c",
    'for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done',
  ]);
  const pins: Pin[] = [];
  for (const line of listing.stdout.split("\n")) {
    const fingerprint = /SHA256:[A-Za-z0-9+/]+/.exec(line)?.[0];
    const tag = /\(([A-Z0-9]+)\)\s*$/.exec(line)?.[1];
    const type = tag === undefined ? undefined : KEY_TYPES[tag];
    if (fingerprint !== undefined && type !== undefined) {
      pins.push({ type, fingerprint });
    }
  }
  const publics = await docker(["exec", container, "sh", "-c", "cat /etc/ssh/ssh_host_*_key.pub"]);
  const lines = publics.stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/).slice(0, 2).join(" "))
    .filter((line) => line.length > 0);
  if (pins.length === 0) {
    throw new Error(`no host keys found on ${container}`);
  }
  return { pins, lines };
}

const SSH_CONFIG = `Host m1
  HostName ${M1}
  User dev

Host jump
  HostName ${JUMP}
  User dev

Host via-jump
  HostName m1-inner
  User dev
  ProxyJump jump

Host via-two-jumps
  HostName m1-inner
  User dev
  ProxyJump limited,jump

Host via-cmd
  HostName m1-inner
  User dev
  ProxyCommand ssh -F /data/ssh/config -W %h:%p jump

Host inner-direct
  HostName m1-inner
  User dev

Host limited
  HostName ${M2}
  User dev

Host as-root
  HostName ${M1}
  User root

Host *
  IdentityFile /data/ssh/id_ed25519
  IdentitiesOnly yes
  BatchMode yes
  StrictHostKeyChecking yes
  UserKnownHostsFile /data/ssh/known_hosts
  ConnectTimeout 5
`;

async function main(): Promise<number> {
  const keep = process.argv.includes("--keep");
  const filter = process.argv.find((arg) => arg.startsWith("--filter="))?.slice("--filter=".length);
  console.log("building test images");
  await docker(["build", "-q", "-t", MACHINE_IMAGE, "-f", `${DOCKER_DIR}/machine.Dockerfile`, DOCKER_DIR]);
  await docker(["build", "-q", "-t", HUB_IMAGE, "-f", `${DOCKER_DIR}/hub.Dockerfile`, DOCKER_DIR]);
  await cleanup();
  try {
    await docker(["network", "create", NET]);
    await docker(["network", "create", "--internal", INNER]);
    await docker([
      "run",
      "-d",
      "--name",
      HUB,
      "--network",
      NET,
      "--cap-add",
      "NET_ADMIN",
      "-v",
      `${ROOT}:/src:ro`,
      "-v",
      `${CACHE_VOLUME}:/root/.bun/install/cache`,
      HUB_IMAGE,
      "sleep",
      "infinity",
    ]);
    console.log("copying the repository and installing dependencies in the test hub");
    await inHub(
      "set -e; mkdir -p /work; cd /src; tar --exclude=./node_modules --exclude='*/node_modules' --exclude=./tmp --exclude=./.git --exclude='*/dist' -cf - . | tar -C /work -xf -; cd /work; bun install --frozen-lockfile >/tmp/install.log 2>&1 || { cat /tmp/install.log; exit 1; }",
    );
    await inHub(
      "set -e; install -d -m 700 /data/ssh; ssh-keygen -q -t ed25519 -N '' -C apex-hub-test -f /data/ssh/id_ed25519",
    );
    const publicKey = (await inHub("cat /data/ssh/id_ed25519.pub")).trim();
    console.log("starting test machines");
    await docker([
      "run",
      "-d",
      "--name",
      M1,
      "--network",
      NET,
      "-e",
      `AUTHORIZED_KEY=${publicKey}`,
      MACHINE_IMAGE,
    ]);
    await docker(["network", "connect", "--alias", "m1-inner", INNER, M1]);
    await docker([
      "run",
      "-d",
      "--name",
      JUMP,
      "--network",
      NET,
      "-e",
      `AUTHORIZED_KEY=${publicKey}`,
      MACHINE_IMAGE,
    ]);
    await docker(["network", "connect", INNER, JUMP]);
    await docker([
      "run",
      "-d",
      "--name",
      M2,
      "--network",
      NET,
      "-e",
      `AUTHORIZED_KEY=${publicKey}`,
      "-e",
      "MAX_SESSIONS=3",
      MACHINE_IMAGE,
    ]);
    await inHub("ssh-keygen -q -t ed25519 -N '' -C apex-hub-inner -f /data/ssh/inner_ed25519");
    const innerKey = (await inHub("cat /data/ssh/inner_ed25519.pub")).trim();
    await docker([
      "exec",
      "-u",
      "dev",
      M1,
      "sh",
      "-c",
      `printf '%s\\n' '${innerKey}' >> /home/dev/.ssh/authorized_keys`,
    ]);
    const m1 = await hostKeys(M1);
    const jump = await hostKeys(JUMP);
    const m2 = await hostKeys(M2);
    const knownHosts = [
      ...m1.lines.map((line) => `${M1},m1-inner ${line}`),
      ...jump.lines.map((line) => `${JUMP} ${line}`),
      ...m2.lines.map((line) => `${M2} ${line}`),
    ].join("\n");
    const env = {
      configPath: "/data/ssh/config",
      identityFile: "/data/ssh/id_ed25519",
      innerIdentityFile: "/data/ssh/inner_ed25519",
      marker: MARKER,
      pins: {
        [`${M1}:22`]: m1.pins,
        "m1-inner:22": m1.pins,
        [`${JUMP}:22`]: jump.pins,
        [`${M2}:22`]: m2.pins,
      },
      hosts: { m1: M1, m2: M2, jump: JUMP },
    };
    await inHub("cat > /data/ssh/config && chmod 600 /data/ssh/config", SSH_CONFIG);
    await inHub("cat > /data/ssh/known_hosts && chmod 600 /data/ssh/known_hosts", `${knownHosts}\n`);
    await inHub("cat > /data/env.json", JSON.stringify(env, null, 2));
    console.log("running machine tests in the Linux test hub");
    const test = Bun.spawn(
      [
        "docker",
        "exec",
        "-e",
        "APEX_SSH_TEST_ENV=/data/env.json",
        HUB,
        "sh",
        "-c",
        `rm -f ${MARKER}; cd /work && bun test ${filter === undefined ? "" : `-t '${filter.replaceAll("'", "")}'`} ./packages/machine ./packages/server/runs ./packages/server/attachments ./packages/server/files ./packages/server/terminals ./apps/server/src/control.test.ts`,
      ],
      { stdout: "inherit", stderr: "inherit", stdin: "ignore" },
    );
    const code = await test.exited;
    const ran = await docker(["exec", HUB, "cat", MARKER], undefined, true);
    const missing = REQUIRED_SUITES.filter((suite) => !ran.stdout.split("\n").includes(suite));
    if (filter === undefined && missing.length > 0) {
      console.error(`integration suites that did not run: ${missing.join(", ")}`);
      return 1;
    }
    if (ran.code !== 0) {
      console.error("no integration suite ran");
      return 1;
    }
    return code;
  } finally {
    if (keep) {
      console.log(`left running for inspection: ${HUB}, ${M1}, ${M2}, ${JUMP}`);
    } else {
      await cleanup();
    }
  }
}

process.exitCode = await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  return 1;
});
