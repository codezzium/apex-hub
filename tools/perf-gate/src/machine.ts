import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { RunHost } from "@apex-hub/machine-runs";
import { hopKey, MachineConnection, type PinnedKey } from "@apex-hub/machine-ssh";
import type { Row } from "./row";

const HUB_ID = "perfgate";

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? Number.NaN;
}

export async function machineHop(root: string): Promise<Row[]> {
  const dataDir = join(root, "tmp", "local-hub");
  const db = new Database(join(dataDir, "hub.db"), { readonly: true });
  const machine = db
    .query<{ id: string; space_id: string; ssh_alias: string; name: string }, []>(
      "SELECT id, space_id, ssh_alias, name FROM machines WHERE removed_at IS NULL ORDER BY created_at LIMIT 1",
    )
    .get();
  const grant = db
    .query<{ os_user: string }, [string]>(
      "SELECT os_user FROM grants WHERE machine_id = ? AND removed_at IS NULL LIMIT 1",
    )
    .get(machine?.id ?? "");
  const pins = db
    .query<{ hop: string; key_type: string; fingerprint: string }, [string]>(
      "SELECT hop, key_type, fingerprint FROM host_keys WHERE machine_id = ?",
    )
    .all(machine?.id ?? "");
  db.close();
  if (machine === null || grant === null) {
    throw new Error("the local hub has no machine with access; add one in its console first");
  }
  const connection = new MachineConnection({
    alias: machine.ssh_alias,
    user: grant.os_user,
    configPath: join(dataDir, "ssh", "config"),
    identityFile: join(dataDir, "ssh", "spaces", machine.space_id, "id_ed25519"),
    pins: (hop): readonly PinnedKey[] =>
      pins
        .filter((pin) => pin.hop === hopKey(hop))
        .map((pin) => ({ type: pin.key_type, fingerprint: pin.fingerprint })),
  });
  const rows: Row[] = [];
  const label = machine.name;
  const host = new RunHost(connection, HUB_ID);
  const runIds: string[] = [];
  try {
    await connection.connect();
    const trips: number[] = [];
    for (let index = 0; index < 20; index++) {
      const started = performance.now();
      await connection.exec("true");
      trips.push(performance.now() - started);
    }
    rows.push({
      scenario: "NET",
      name: `${label}: exec round trip p50`,
      value: percentile(trips, 50),
      unit: "ms",
      reportOnly: true,
    });

    const runId = `r_${randomBytes(6).toString("hex")}`;
    runIds.push(runId);
    await host.start({ runId, argv: ["cat"], cwd: "~" });
    const arrived = new Map<string, number>();
    const attachment = await host.attach(runId, { out: 0, err: 0 }, (lines) => {
      for (const line of lines) {
        arrived.set(line.text, performance.now());
      }
    });
    const writer = await host.writer(runId);
    const hops: number[] = [];
    for (let index = 0; index < 50; index++) {
      const text = `ping-${index}`;
      const started = performance.now();
      await writer.send(text);
      while (!arrived.has(text) && performance.now() - started < 5000) {
        await Bun.sleep(1);
      }
      const at = arrived.get(text);
      if (at !== undefined) {
        hops.push(at - started);
      }
      await Bun.sleep(20);
    }
    rows.push({
      scenario: "NET",
      name: `${label}: line hub → machine → hub p50`,
      value: percentile(hops, 50),
      unit: "ms",
      reportOnly: true,
    });
    rows.push({
      scenario: "NET",
      name: `${label}: line hub → machine → hub p95`,
      value: percentile(hops, 95),
      unit: "ms",
      reportOnly: true,
    });
    await writer.close();
    await attachment.detach();

    const attachments = [];
    for (let index = 0; index < 5; index++) {
      const idle = `r_${randomBytes(6).toString("hex")}`;
      runIds.push(idle);
      await host.start({ runId: idle, argv: ["cat"], cwd: "~" });
      attachments.push(await host.attach(idle, { out: 0, err: 0 }, () => undefined));
    }
    await Bun.sleep(15_000);
    const usage = await connection.exec(
      `cd "$HOME/.local/state/apex-hub/${HUB_ID}/runs" 2>/dev/null || exit 0
children=$(cat */child 2>/dev/null | sort -u)
pids=$( (cat */pid */keeper 2>/dev/null; pgrep -f "apex-hub/${HUB_ID}") | sort -u | while read -r p; do
  [ -r "/proc/$p/stat" ] || continue
  [ "$p" = "$$" ] && continue
  [ "$(awk '{print $4}' "/proc/$p/stat")" = "$$" ] && continue
  case " $children " in *" $p "*) continue ;; esac
  echo "$p"
done)
ticks() { for p in $pids; do [ -r "/proc/$p/stat" ] && awk '{print $14 + $15}' "/proc/$p/stat"; done | awk '{s += $1} END {print s + 0}'; }
a=$(ticks)
sleep 10
b=$(ticks)
rss=$(for p in $pids; do [ -r "/proc/$p/status" ] && awk '/^VmRSS/ {print $2}' "/proc/$p/status"; done | awk '{s += $1} END {print s + 0}')
echo "$a $b $(getconf CLK_TCK) $rss $(echo $pids | wc -w)"`,
      { timeoutMs: 30_000 },
    );
    const [before = "0", after = "0", tick = "100", kb = "0", count = "0"] = usage.stdout.trim().split(/\s+/);
    rows.push({
      scenario: "S13",
      name: `${label}: helpers for 5 idle runs, CPU (${count} processes)`,
      value: ((Number(after) - Number(before)) / Number(tick) / 10) * 100,
      unit: "%",
      budget: "helperIdlePercent",
    });
    rows.push({
      scenario: "S13",
      name: `${label}: helpers for 5 idle runs, memory`,
      value: Number(kb) / 1024,
      unit: "MB",
      budget: "helperRssMb",
    });
    for (const attachment of attachments) {
      await attachment.detach();
    }
  } finally {
    for (const runId of runIds) {
      await host.stop(runId, "stopped", 1000).catch(() => undefined);
      await host.forget(runId).catch(() => undefined);
    }
    await connection.exec(`rm -rf "$HOME/.local/state/apex-hub/${HUB_ID}"`).catch(() => undefined);
    await connection.close();
  }
  return rows;
}
