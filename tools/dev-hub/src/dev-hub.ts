import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { Transport } from "@apex-hub/machine-ssh";
import { fakeShells, withShell } from "@apex-hub/machine-terminals/testing";
import { UploadResultSchema, uploadPath } from "@apex-hub/protocol";
import { ACCOUNTS, type Accounts } from "@apex-hub/server-accounts";
import { type MemoryVault, probeOutput, rateInfo } from "@apex-hub/server-accounts/testing";
import { composeHub, coreServerModules, type Hub, serveHub } from "@apex-hub/server-app";
import type { FileMachine } from "@apex-hub/server-attachments/testing";
import { FLEET } from "@apex-hub/server-fleet";
import { AUTH, SPACES, USERS } from "@apex-hub/server-identity";
import { JOURNAL } from "@apex-hub/server-journal";
import { defineServerModule, type HubConfig, type Logger } from "@apex-hub/server-kernel";
import { RUNS } from "@apex-hub/server-runs";
import { MemoryHost } from "@apex-hub/server-runs/testing";
import { SESSIONS } from "@apex-hub/server-sessions";
import { testPostgres, testSchema } from "@apex-hub/server-store/testing";
import {
  DevVault,
  Outages,
  refusalOf,
  type Troubles,
  troubledHost,
  troubledSetupToken,
  troubledTransport,
  troubledVault,
} from "./failures";
import { fakeDisk, fakeMachine, type ToldRecord } from "./folders";
import { PAST_IDS } from "./past";
import { samplePdf, samplePicture } from "./samples";
import { sampleSite } from "./site";

export interface DevHubOptions {
  readonly dataDir: string;
  readonly port: number;
  readonly webDist: string | null;
  readonly tickMs: number;
  readonly history: number;
  readonly log: Logger;
  readonly accounts?: boolean;
  readonly probeMinutes?: number;
  readonly empty?: boolean;
  readonly shell?: Transport;
  readonly hostname?: string;
}

export interface DevHub {
  readonly url: string;
  readonly hub: Hub;
  readonly userId: string;
  readonly disk: FileMachine;
  stop(): Promise<void>;
}

interface DevAccount {
  readonly label: string;
  readonly fiveHour: number;
  readonly sevenDay: number;
  readonly status: string;
}

const DEV_ACCOUNTS: readonly DevAccount[] = [
  { label: "Work", fiveHour: 0.18, sevenDay: 0.07, status: "allowed" },
  { label: "Personal", fiveHour: 0.83, sevenDay: 0.41, status: "allowed" },
  { label: "Spare", fiveHour: 1, sevenDay: 0.66, status: "rejected" },
];

const devToken = (): string =>
  `sk-ant-oat01-${Buffer.from(crypto.getRandomValues(new Uint8Array(30))).toString("base64url")}`;

async function seedAccounts(accounts: Accounts, vault: MemoryVault, userId: string): Promise<void> {
  for (const seed of DEV_ACCOUNTS) {
    const account = await accounts.addToken(userId, { token: devToken(), label: seed.label });
    vault.readings.set(account.id, () => {
      const now = Date.now();
      return probeOutput(
        rateInfo({
          five_hour: { utilization: seed.fiveHour, resetsAt: now + 2 * 3_600_000, status: seed.status },
          seven_day: { utilization: seed.sevenDay, resetsAt: now + 4 * 86_400_000 },
        }),
      );
    });
  }
}

export async function startDevHub(options: DevHubOptions): Promise<DevHub> {
  await rm(options.dataDir, { recursive: true, force: true });
  let userId: string | null = null;
  const devAuth = defineServerModule({
    manifest: { id: "devauth", phase: 99 },
    setup(ctx) {
      ctx.auth.provider("fixed", {
        authenticate: () => (userId === null ? null : { realm: "user", id: userId }),
      });
    },
  });
  const config: HubConfig = {
    dataDir: options.dataDir,
    host: "127.0.0.1",
    port: options.port,
    webDist: options.webDist !== null && existsSync(options.webDist) ? options.webDist : null,
    modules: {
      devauth: { enabled: true, settings: {} },
      updates: { settings: { claudeUpdateMinutes: 0 } },
      ...(options.probeMinutes === undefined
        ? {}
        : { accounts: { settings: { usageProbeMinutes: options.probeMinutes } } }),
    },
  };
  const postgres = testPostgres();
  const hub = await composeHub({
    ...(postgres === null ? {} : { postgres, postgresSchema: testSchema() }),
    config,
    modules: [...coreServerModules, devAuth],
    log: options.log,
    deferStart: true,
  });
  const host = new MemoryHost(options.tickMs);
  const troubles: Troubles = { fleet: hub.service(FLEET), outages: new Outages() };
  hub.service(RUNS).setHostFactory((grantId) => troubledHost(troubles, grantId, host));
  const vault = new DevVault(hub.service(FLEET).hubId);
  vault.anonymous = true;
  hub.service(ACCOUNTS).setVaultFactory((grantId) => troubledVault(troubles, grantId, vault.port(grantId)));
  host.secrets = (path) => vault.tokenAt(path);
  host.refusalFor = refusalOf;
  host.now = () => Date.now();
  for (const id of PAST_IDS) {
    host.transcripts.set(id, [id]);
  }
  hub.service(ACCOUNTS).setLoginTransport((grantId) => troubledSetupToken(troubles, grantId, devToken()));
  const disk = fakeDisk();
  const recordOf = (claudeId: string): ToldRecord => ({
    known: host.transcripts.get(claudeId) ?? [],
    wentOut: [...host.specs].reduce(
      (times, [runId, { argv }]) =>
        times +
        (argv.includes(claudeId)
          ? (host.runs.get(runId)?.inputs.filter((line) => line.includes('"text":"outside"')).length ?? 0)
          : 0),
      0,
    ),
  });
  const site = sampleSite();
  hub.service(FLEET).setConnector((target) => {
    const fake = { ...fakeMachine(target.user, disk, recordOf), forward: site.forward };
    const machine = withShell(fake, options.shell ?? fakeShells());
    return troubledTransport(troubles, target, machine);
  });
  await hub.start();

  const auth = hub.service(AUTH);
  const code = auth.firstRunCode();
  if (code === null) {
    throw new Error("the dev hub expected a fresh data folder");
  }
  const first = await auth.firstRun(
    code,
    { username: "dev", displayName: "Dev", password: "dev-hub-password" },
    null,
  );
  auth.signOut(first.token);
  const person = hub.service(USERS).get(first.principal.id);
  if (person === null) {
    throw new Error("the dev hub lost its first person");
  }
  userId = person.id;
  const open = (): DevHub => {
    const server = serveHub(hub, { hostname: options.hostname ?? "127.0.0.1", port: options.port });
    return {
      url: server.url.toString(),
      hub,
      userId: person.id,
      disk,
      async stop() {
        await server.stop(true);
        await site.stop();
        await hub.close();
      },
    };
  };
  if (options.empty === true) {
    return open();
  }
  const fleet = hub.service(FLEET);
  const sessions = hub.service(SESSIONS);
  const spaces = hub.service(SPACES);
  const users = hub.service(USERS);
  const teammate = users.create({ username: "deniz", displayName: "Deniz" });
  const outsider = users.create({ username: "mert", displayName: "Mert" });
  const acme = spaces.createTeam(person.id, "Acme");
  spaces.invite(acme.id, teammate.id, person.id);
  spaces.accept(acme.id, teammate.id);
  const lab = spaces.createTeam(outsider.id, "Lab");
  spaces.invite(lab.id, person.id, outsider.id);
  const devBox = await fleet.addMachine({
    spaceId: spaces.personal(person.id).id,
    name: "dev-box",
    hostName: "127.0.0.1",
  });
  const buildServer = await fleet.addMachine({
    spaceId: acme.id,
    name: "build-server",
    hostName: "127.0.0.1",
  });
  fleet.addGrant({ userId: teammate.id, machineId: buildServer.id, osUser: "deniz" });
  const devGrant = fleet.addGrant({ userId: person.id, machineId: devBox.id, osUser: "dev" });
  const buildGrant = fleet.addGrant({ userId: person.id, machineId: buildServer.id, osUser: "deploy" });
  const incusGrant = fleet.addGrant({ userId: person.id, machineId: devBox.id, osUser: "apex-incus" });
  await fleet.inspect(devGrant.id);
  await fleet.inspect(incusGrant.id);
  fleet.setPool({
    machineId: devBox.id,
    grantId: incusGrant.id,
    openTo: "everyone",
    teamIds: [],
    perPerson: 2,
    maxDiskGb: 50,
    maxCpus: null,
    maxMemGb: null,
  });
  fleet.setUpkeep(devBox.id, Date.now(), {
    checkedAt: Date.now(),
    incus: {
      installed: "1:7.7-debian13-202612061644",
      newest: "1:7.8-debian13-202612181624",
      newer: true,
      byHub: true,
      held: true,
    },
    reboot: { running: "6.12.121+deb13-amd64", installed: "6.12.122+deb13-amd64" },
    autoUpdates: false,
  });

  const journal = hub.service(JOURNAL);
  const origin = `http://127.0.0.1:${options.port}`;
  const attach = async (sessionId: string, name: string, body: Uint8Array<ArrayBuffer>): Promise<string> => {
    const response = await hub.fetch(
      new Request(`${origin}${uploadPath(sessionId, crypto.randomUUID(), name)}`, {
        method: "POST",
        headers: { origin, "content-type": "application/octet-stream" },
        body,
      }),
    );
    return UploadResultSchema.parse(await response.json()).file.id;
  };
  const turn = async (sessionId: string, text: string, files: readonly string[] = []): Promise<void> => {
    const { seq } = sessions.send(person.id, sessionId, text, crypto.randomUUID(), files);
    while (!(await journal.after(sessionId, seq, 200)).some((item) => item.kind === "result")) {
      await Bun.sleep(2);
    }
  };
  const welcome = sessions.create(person.id, {
    grantId: devGrant.id,
    cwd: "/home/dev/projects/shop",
    title: "Try the dev hub",
  });
  await turn(welcome.id, "help");
  await turn(welcome.id, "run git status");
  const history = sessions.create(person.id, {
    grantId: devGrant.id,
    cwd: "/home/dev/projects/shop",
    title: "Long history",
  });
  for (let index = 1; index <= options.history; index++) {
    await turn(history.id, `message ${index}`);
  }
  if (options.accounts === true) {
    await seedAccounts(hub.service(ACCOUNTS), vault, person.id);
  }
  const pictures = sessions.create(person.id, {
    grantId: devGrant.id,
    cwd: "/home/dev/projects/shop",
    title: "Files and images",
  });
  await turn(pictures.id, "What does the report say about the screenshot?", [
    await attach(pictures.id, "annual report.pdf", samplePdf("Annual report")),
    await attach(pictures.id, "screenshot.png", samplePicture(960, 640)),
  ]);
  const asked = sessions.create(person.id, {
    grantId: devGrant.id,
    cwd: "/home/dev/projects/shop",
    title: "Questions and plans",
  });
  await turn(asked.id, "say Type **ask** for questions with choices, or **plan** for a plan to approve.");
  const changed = sessions.create(person.id, {
    grantId: devGrant.id,
    cwd: "/home/dev/projects/shop",
    title: "Changed lines",
  });
  for (const text of ["newfile 30", "badedit", "rewrite", "newfile", "edit"]) {
    await turn(changed.id, text);
  }
  const waiting = sessions.create(person.id, {
    grantId: buildGrant.id,
    cwd: "/srv/infra",
    title: "Deploy check",
  });
  await sessions.send(person.id, waiting.id, "tool systemctl restart web", crypto.randomUUID());
  sessions.readAll(person.id);

  return open();
}
