import { newId, type ServiceKey, serviceKey } from "@apex-hub/server-kernel";
import type { Database } from "@apex-hub/server-store";

export type SpaceKind = "personal" | "team";
export type SpaceRole = "owner" | "admin" | "member";
export type MemberStatus = "invited" | "active";

export interface Space {
  readonly id: string;
  readonly kind: SpaceKind;
  readonly name: string;
  readonly ownerId: string | null;
  readonly createdAt: number;
}

export interface Membership {
  readonly spaceId: string;
  readonly userId: string;
  readonly role: SpaceRole;
  readonly status: MemberStatus;
  readonly invitedBy: string | null;
  readonly createdAt: number;
  readonly joinedAt: number | null;
}

export interface Spaces {
  personal(userId: string): Space;
  get(spaceId: string): Space | null;
  all(): readonly Space[];
  ofUser(userId: string): readonly { readonly space: Space; readonly membership: Membership }[];
  createTeam(ownerId: string, name: string): Space;
  rename(spaceId: string, name: string): void;
  markDeleted(spaceId: string): void;
  members(spaceId: string): readonly Membership[];
  membership(spaceId: string, userId: string): Membership | null;
  invite(spaceId: string, userId: string, invitedBy: string): Membership;
  accept(spaceId: string, userId: string): Membership;
  removeMember(spaceId: string, userId: string): void;
  setRole(spaceId: string, userId: string, role: SpaceRole): void;
  forget(userId: string): void;
}

export const SPACES: ServiceKey<Spaces> = serviceKey<Spaces>("identity", "spaces");

export const SPACE_NAME = /^\S(?:.{0,62}\S)?$/u;

interface SpaceRow {
  readonly id: string;
  readonly kind: SpaceKind;
  readonly name: string;
  readonly owner_id: string | null;
  readonly created_at: number;
}

interface MemberRow {
  readonly space_id: string;
  readonly user_id: string;
  readonly role: SpaceRole;
  readonly status: MemberStatus;
  readonly invited_by: string | null;
  readonly created_at: number;
  readonly joined_at: number | null;
}

const toSpace = (row: SpaceRow): Space => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  ownerId: row.owner_id,
  createdAt: row.created_at,
});

const toMember = (row: MemberRow): Membership => ({
  spaceId: row.space_id,
  userId: row.user_id,
  role: row.role,
  status: row.status,
  invitedBy: row.invited_by,
  createdAt: row.created_at,
  joinedAt: row.joined_at,
});

export function createSpaces(db: Database, now: () => number): Spaces {
  const spaceSelect =
    "SELECT s.id, s.kind, CASE WHEN s.kind = 'personal' THEN coalesce(u.display_name, s.name) ELSE s.name END AS name, s.owner_id, s.created_at FROM spaces s LEFT JOIN users u ON u.id = s.owner_id";
  const byId = db.query<SpaceRow, [string]>(`${spaceSelect} WHERE s.id = ? AND s.deleted_at IS NULL`);
  const personalOf = db.query<SpaceRow, [string]>(
    `${spaceSelect} WHERE s.kind = 'personal' AND s.owner_id = ? AND s.deleted_at IS NULL`,
  );
  const allSpaces = db.query<SpaceRow, []>(
    `${spaceSelect} WHERE s.deleted_at IS NULL ORDER BY s.kind, name COLLATE NOCASE, s.id`,
  );
  const insertSpace = db.query<unknown, [string, SpaceKind, string, string | null, number]>(
    "INSERT INTO spaces (id, kind, name, owner_id, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const renameSpace = db.query<unknown, [string, string]>("UPDATE spaces SET name = ? WHERE id = ?");
  const deleteSpace = db.query<unknown, [number, string]>(
    "UPDATE spaces SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
  );
  const dropMembers = db.query<unknown, [string]>("DELETE FROM space_members WHERE space_id = ?");
  const memberSelect =
    "SELECT space_id, user_id, role, status, invited_by, created_at, joined_at FROM space_members";
  const membersOf = db.query<MemberRow, [string]>(
    `${memberSelect} WHERE space_id = ? ORDER BY status, CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, created_at, user_id`,
  );
  const memberOf = db.query<MemberRow, [string, string]>(
    `${memberSelect} WHERE space_id = ? AND user_id = ?`,
  );
  const insertMember = db.query<
    unknown,
    [string, string, SpaceRole, MemberStatus, string | null, number, number | null]
  >(
    "INSERT INTO space_members (space_id, user_id, role, status, invited_by, created_at, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const activate = db.query<unknown, [number, string, string]>(
    "UPDATE space_members SET status = 'active', joined_at = ? WHERE space_id = ? AND user_id = ? AND status = 'invited'",
  );
  const forgetInviter = db.query<unknown, [string]>(
    "UPDATE space_members SET invited_by = NULL WHERE invited_by = ?",
  );
  const removeMember = db.query<unknown, [string, string]>(
    "DELETE FROM space_members WHERE space_id = ? AND user_id = ?",
  );
  const setRole = db.query<unknown, [SpaceRole, string, string]>(
    "UPDATE space_members SET role = ? WHERE space_id = ? AND user_id = ?",
  );
  const forUser = db.query<
    SpaceRow & {
      readonly m_role: SpaceRole;
      readonly m_status: MemberStatus;
      readonly m_invited_by: string | null;
      readonly m_created_at: number;
      readonly m_joined_at: number | null;
    },
    [string]
  >(
    `SELECT s.id, s.kind, CASE WHEN s.kind = 'personal' THEN coalesce(u.display_name, s.name) ELSE s.name END AS name, s.owner_id, s.created_at, m.role AS m_role, m.status AS m_status, m.invited_by AS m_invited_by, m.created_at AS m_created_at, m.joined_at AS m_joined_at FROM space_members m JOIN spaces s ON s.id = m.space_id LEFT JOIN users u ON u.id = s.owner_id WHERE m.user_id = ? AND s.deleted_at IS NULL ORDER BY s.kind, m.status, name COLLATE NOCASE, s.id`,
  );

  const requireMember = (spaceId: string, userId: string): Membership => {
    const row = memberOf.get(spaceId, userId);
    if (row === null) {
      throw new Error(`no member ${userId} in space ${spaceId}`);
    }
    return toMember(row);
  };

  const spaces: Spaces = {
    personal(userId) {
      const found = personalOf.get(userId);
      if (found !== null) {
        return toSpace(found);
      }
      const at = now();
      const id = newId("sp", at);
      db.transaction(() => {
        insertSpace.run(id, "personal", "", userId, at);
        insertMember.run(id, userId, "owner", "active", null, at, at);
      })();
      const created = personalOf.get(userId);
      if (created === null) {
        throw new Error("personal space was not stored");
      }
      return toSpace(created);
    },
    get(spaceId) {
      const row = byId.get(spaceId);
      return row === null ? null : toSpace(row);
    },
    all() {
      return allSpaces.all().map(toSpace);
    },
    ofUser(userId) {
      spaces.personal(userId);
      return forUser.all(userId).map((row) => ({
        space: toSpace(row),
        membership: {
          spaceId: row.id,
          userId,
          role: row.m_role,
          status: row.m_status,
          invitedBy: row.m_invited_by,
          createdAt: row.m_created_at,
          joinedAt: row.m_joined_at,
        },
      }));
    },
    createTeam(ownerId, name) {
      if (!SPACE_NAME.test(name)) {
        throw new Error(`invalid team name "${name}"`);
      }
      const at = now();
      const id = newId("sp", at);
      db.transaction(() => {
        insertSpace.run(id, "team", name, null, at);
        insertMember.run(id, ownerId, "owner", "active", null, at, at);
      })();
      const row = byId.get(id);
      if (row === null) {
        throw new Error("team was not stored");
      }
      return toSpace(row);
    },
    rename(spaceId, name) {
      if (!SPACE_NAME.test(name)) {
        throw new Error(`invalid team name "${name}"`);
      }
      renameSpace.run(name, spaceId);
    },
    markDeleted(spaceId) {
      db.transaction(() => {
        deleteSpace.run(now(), spaceId);
        dropMembers.run(spaceId);
      })();
    },
    members(spaceId) {
      return membersOf.all(spaceId).map(toMember);
    },
    membership(spaceId, userId) {
      const row = memberOf.get(spaceId, userId);
      return row === null ? null : toMember(row);
    },
    invite(spaceId, userId, invitedBy) {
      insertMember.run(spaceId, userId, "member", "invited", invitedBy, now(), null);
      return requireMember(spaceId, userId);
    },
    accept(spaceId, userId) {
      activate.run(now(), spaceId, userId);
      return requireMember(spaceId, userId);
    },
    removeMember(spaceId, userId) {
      removeMember.run(spaceId, userId);
    },
    setRole(spaceId, userId, role) {
      setRole.run(role, spaceId, userId);
    },
    forget(userId) {
      forgetInviter.run(userId);
    },
  };
  return spaces;
}
