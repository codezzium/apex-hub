import { PREVIEW_SCOPES } from "@apex-hub/protocol";
import type { Database } from "@apex-hub/server-store";
import { z } from "zod";
import { labelFrom } from "./address";
import type { Scoped } from "./rules";

export interface LabelRow {
  readonly label: string;
  readonly grant_id: string;
  readonly hub: string | null;
}

export interface Share {
  readonly id: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly grantId: string;
  readonly port: number;
  readonly path: string;
  readonly scoped: Scoped;
  readonly createdAt: number;
  readonly until: number | null;
}

interface ShareRow {
  readonly id: string;
  readonly user_id: string;
  readonly session_id: string;
  readonly grant_id: string;
  readonly port: number;
  readonly path: string;
  readonly scope: string;
  readonly rules: string;
  readonly created_at: number;
  readonly until_at: number | null;
}

const RuleSchema = z.object({
  path: z.string(),
  folder: z.boolean(),
  part: z.enum(["page", "frame", "asset", "data"]),
});
const ScopedSchema = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal(PREVIEW_SCOPES[0]), rules: z.array(RuleSchema) }),
  z.object({ scope: z.literal(PREVIEW_SCOPES[1]), regex: z.boolean(), patterns: z.array(z.string()) }),
  z.object({ scope: z.literal(PREVIEW_SCOPES[2]) }),
]);

const COLUMNS = "id, user_id, session_id, grant_id, port, path, scope, rules, created_at, until_at" as const;

const shareOf = (row: ShareRow): Share => ({
  id: row.id,
  userId: row.user_id,
  sessionId: row.session_id,
  grantId: row.grant_id,
  port: row.port,
  path: row.path,
  scoped: ScopedSchema.parse(JSON.parse(row.rules)),
  createdAt: row.created_at,
  until: row.until_at,
});

export interface PreviewStore {
  labelOf(grantId: string, name: string): string;
  byLabel(label: string): LabelRow | null;
  hubAt(grantId: string, hub: string): void;
  opened(grantId: string, port: number): boolean;
  open(grantId: string, port: number): void;
  add(share: Share): void;
  at(grantId: string, port: number): readonly Share[];
  of(sessionId: string): readonly Share[];
  count(userId: string): number;
  close(userId: string, id: string): Share | null;
  dropSession(sessionId: string): void;
  dropGrant(grantId: string): void;
  dropOld(): void;
}

export function createPreviewStore(db: Database, now: () => number): PreviewStore {
  const labelBy = db.query<LabelRow, [string]>(
    "SELECT label, grant_id, hub FROM preview_labels WHERE label = ?",
  );
  const labelFor = db.query<LabelRow, [string]>(
    "SELECT label, grant_id, hub FROM preview_labels WHERE grant_id = ?",
  );
  const insertLabel = db.query<unknown, [string, string]>(
    "INSERT INTO preview_labels (label, grant_id) VALUES (?, ?)",
  );
  const setHub = db.query<unknown, [string, string]>("UPDATE preview_labels SET hub = ? WHERE grant_id = ?");
  const portOf = db.query<{ port: number }, [string, number]>(
    "SELECT port FROM preview_ports WHERE grant_id = ? AND port = ?",
  );
  const insertPort = db.query<unknown, [string, number, number]>(
    "INSERT INTO preview_ports (grant_id, port, opened_at) VALUES (?, ?, ?) ON CONFLICT (grant_id, port) DO UPDATE SET opened_at = excluded.opened_at",
  );
  const insertShare = db.query<
    unknown,
    [string, string, string, string, number, string, string, string, number, number | null]
  >(`INSERT INTO preview_shares (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const sharesAt = db.query<ShareRow, [string, number, number]>(
    `SELECT ${COLUMNS} FROM preview_shares WHERE grant_id = ? AND port = ? AND (until_at IS NULL OR until_at > ?) ORDER BY created_at DESC`,
  );
  const sharesOf = db.query<ShareRow, [string, number]>(
    `SELECT ${COLUMNS} FROM preview_shares WHERE session_id = ? AND (until_at IS NULL OR until_at > ?) ORDER BY created_at DESC`,
  );
  const shareBy = db.query<ShareRow, [string, string]>(
    `SELECT ${COLUMNS} FROM preview_shares WHERE id = ? AND user_id = ?`,
  );
  const counted = db.query<{ n: number }, [string, number]>(
    "SELECT COUNT(*) AS n FROM preview_shares WHERE user_id = ? AND (until_at IS NULL OR until_at > ?)",
  );
  const dropShare = db.query<unknown, [string]>("DELETE FROM preview_shares WHERE id = ?");
  const dropShares = db.query<unknown, [string]>("DELETE FROM preview_shares WHERE session_id = ?");
  const dropGrantShares = db.query<unknown, [string]>("DELETE FROM preview_shares WHERE grant_id = ?");
  const dropPorts = db.query<unknown, [string]>("DELETE FROM preview_ports WHERE grant_id = ?");
  const dropLabel = db.query<unknown, [string]>("DELETE FROM preview_labels WHERE grant_id = ?");
  const dropOver = db.query<unknown, [number]>(
    "DELETE FROM preview_shares WHERE until_at IS NOT NULL AND until_at <= ?",
  );

  return {
    labelOf(grantId, name) {
      const known = labelFor.get(grantId);
      if (known !== null) {
        return known.label;
      }
      const wanted = labelFrom(name);
      let label = wanted;
      for (let turn = 2; labelBy.get(label) !== null; turn++) {
        label = `${wanted}-${turn}`;
      }
      insertLabel.run(label, grantId);
      return label;
    },
    byLabel: (label) => labelBy.get(label),
    hubAt(grantId, hub) {
      if (labelFor.get(grantId)?.hub !== hub) {
        setHub.run(hub, grantId);
      }
    },
    opened: (grantId, port) => portOf.get(grantId, port) !== null,
    open: (grantId, port) => void insertPort.run(grantId, port, now()),
    add(share) {
      const { scoped } = share;
      insertShare.run(
        share.id,
        share.userId,
        share.sessionId,
        share.grantId,
        share.port,
        share.path,
        scoped.scope,
        JSON.stringify(scoped),
        share.createdAt,
        share.until,
      );
    },
    at: (grantId, port) => sharesAt.all(grantId, port, now()).map(shareOf),
    of: (sessionId) => sharesOf.all(sessionId, now()).map(shareOf),
    count: (userId) => counted.get(userId, now())?.n ?? 0,
    close(userId, id) {
      const row = shareBy.get(id, userId);
      if (row === null) {
        return null;
      }
      dropShare.run(id);
      return shareOf(row);
    },
    dropSession: (sessionId) => void dropShares.run(sessionId),
    dropGrant(grantId) {
      dropGrantShares.run(grantId);
      dropPorts.run(grantId);
      dropLabel.run(grantId);
    },
    dropOld: () => void dropOver.run(now()),
  };
}
