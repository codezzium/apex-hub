import {
  HubError,
  type RemovalPreview,
  type RemovalResult,
  refuse,
  type SpaceMachine,
} from "@apex-hub/protocol";
import type { Accounts } from "@apex-hub/server-accounts";
import type { Fleet } from "@apex-hub/server-fleet";
import { type Auth, isUsername, type Settings, type User, type Users } from "@apex-hub/server-identity";
import { newId, type ServiceKey, serviceKey } from "@apex-hub/server-kernel";
import type { Runs } from "@apex-hub/server-runs";
import type { Sessions } from "@apex-hub/server-sessions";
import type { Actor, RemovalScope, SpaceConsole, SpaceOverview } from "@apex-hub/server-spaces";
import type { Database } from "@apex-hub/server-store";
import type { Terminals } from "@apex-hub/server-terminals";

export interface PersonView {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly admin: boolean;
  readonly hasPassword: boolean;
  readonly grants: number;
  readonly teams: number;
}

export interface Overview {
  readonly hubId: string;
  readonly people: readonly PersonView[];
  readonly spaces: readonly SpaceOverview[];
}

export interface LogEntry {
  readonly id: string;
  readonly ts: number;
  readonly adminId: string;
  readonly action: string;
  readonly targetKind: string;
  readonly targetId: string;
  readonly detail: unknown;
}

export interface AdminConsole {
  overview(): Overview;
  markHubHost(adminId: string, machineId: string, isHubHost: boolean): SpaceMachine;
  removeMachine(adminId: string, machineId: string, confirm: string | undefined): Promise<RemovalResult>;
  removeGrant(adminId: string, grantId: string, confirm: string | undefined): Promise<RemovalResult>;
  deleteTeam(adminId: string, spaceId: string, confirm: string | undefined): Promise<RemovalResult>;
  createPerson(
    adminId: string,
    input: { readonly username: string; readonly displayName?: string; readonly locale?: "en" | "tr" },
  ): { readonly person: PersonView; readonly link: string };
  setAdmin(adminId: string, userId: string, admin: boolean): PersonView;
  resetLink(adminId: string, userId: string): { readonly link: string };
  recover(username: string | undefined): { readonly username: string; readonly link: string };
  deletePerson(
    adminId: string,
    userId: string,
    confirm: string,
  ): Promise<{ readonly leftovers: readonly string[] }>;
  preview(scope: RemovalScope): RemovalPreview;
  log(limit: number): readonly LogEntry[];
}

export const ADMIN: ServiceKey<AdminConsole> = serviceKey<AdminConsole>("admin", "console");

export interface AdminDeps {
  readonly db: Database;
  readonly fleet: Fleet;
  readonly users: Users;
  readonly settings: Settings;
  readonly auth: Auth;
  readonly sessions: Sessions;
  readonly runs: Runs;
  readonly terminals: Pick<Terminals, "settleGrant">;
  readonly accounts: Accounts;
  readonly spaces: SpaceConsole;
  readonly teamsOf: (userId: string) => number;
  readonly now: () => number;
}

const STOP_WAIT_MS = 8000;
const SHELL = "shell";

interface LogRow {
  readonly id: string;
  readonly ts: number;
  readonly admin_id: string;
  readonly action: string;
  readonly target_kind: string;
  readonly target_id: string;
  readonly detail: string;
}

export function createAdminConsole(deps: AdminDeps): AdminConsole {
  const { db, fleet, users, settings, auth, sessions, runs, accounts, spaces } = deps;
  const insertLog = db.query<unknown, [string, number, string, string, string, string, string]>(
    "INSERT INTO admin_log (id, ts, admin_id, action, target_kind, target_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const recent = db.query<LogRow, [number]>("SELECT * FROM admin_log ORDER BY ts DESC, id DESC LIMIT ?");

  const record = (adminId: string, action: string, kind: string, id: string, detail: object = {}): void => {
    const at = deps.now();
    insertLog.run(newId("log", at), at, adminId, action, kind, id, JSON.stringify(detail));
  };

  const admin = (adminId: string): Actor => ({ kind: "admin", id: adminId });

  const personView = (user: User): PersonView => ({
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    admin: user.admin,
    hasPassword: users.hasPassword(user.id),
    grants: fleet.grantsOf(user.id).length,
    teams: deps.teamsOf(user.id),
  });

  const keepOneAdmin = (user: User): void => {
    if (user.admin && users.adminCount() <= 1) {
      throw refuse("last_admin");
    }
  };

  return {
    overview() {
      return {
        hubId: fleet.hubId,
        people: users.list().map(personView),
        spaces: spaces.overview(),
      };
    },
    markHubHost(adminId, machineId, isHubHost) {
      const machine = spaces.markHubHost(machineId, isHubHost);
      record(adminId, isHubHost ? "machine.markHubHost" : "machine.unmarkHubHost", "machine", machineId, {
        name: machine.name,
      });
      return machine;
    },
    async removeMachine(adminId, machineId, confirm) {
      const machine = spaces.machineOf(machineId);
      const result = await spaces.removeMachine(admin(adminId), machineId, confirm);
      record(adminId, "machine.remove", "machine", machineId, {
        name: machine?.name ?? "?",
        stopped: result.busy + result.looping + result.idle,
      });
      return result;
    },
    async removeGrant(adminId, grantId, confirm) {
      const grant = fleet.grant(grantId);
      const result = await spaces.removeGrant(admin(adminId), grantId, confirm);
      record(adminId, "grant.remove", "grant", grantId, {
        username: grant === null ? "?" : (users.get(grant.userId)?.username ?? "?"),
        machine: grant?.machineName ?? "?",
        osUser: grant?.osUser ?? "?",
      });
      return result;
    },
    async deleteTeam(adminId, spaceId, confirm) {
      const result = await spaces.deleteTeam(admin(adminId), spaceId, confirm);
      record(adminId, "team.delete", "space", spaceId, { name: confirm ?? "?" });
      return result;
    },
    createPerson(adminId, input) {
      if (!isUsername(input.username)) {
        throw refuse("bad_username");
      }
      if (users.byUsername(input.username) !== null) {
        throw refuse("username_taken", { name: input.username });
      }
      const { locale } = input;
      const user = db.transaction(() => {
        const made = users.create({
          username: input.username,
          ...(input.displayName === undefined || input.displayName.trim() === ""
            ? {}
            : { displayName: input.displayName.trim() }),
          ...(locale === undefined ? {} : { locale }),
        });
        if (locale !== undefined) {
          settings.change(made.id, { language: locale });
        }
        return made;
      })();
      const link = auth.issueLink(user.id, "setup");
      record(adminId, "person.create", "user", user.id, { username: user.username });
      return { person: personView(user), link };
    },
    setAdmin(adminId, userId, admin) {
      const user = users.get(userId);
      if (user === null) {
        throw refuse("person_gone");
      }
      if (user.admin === admin) {
        return personView(user);
      }
      if (!admin) {
        keepOneAdmin(user);
      }
      users.setAdmin(userId, admin);
      record(adminId, admin ? "person.makeAdmin" : "person.dropAdmin", "user", userId, {
        username: user.username,
      });
      return personView({ ...user, admin });
    },
    resetLink(adminId, userId) {
      const user = users.get(userId);
      if (user === null) {
        throw refuse("person_gone");
      }
      if (userId === adminId) {
        throw refuse("own_reset_link");
      }
      const link = auth.issueLink(userId, users.hasPassword(userId) ? "reset" : "setup");
      users.clearPassword(userId);
      auth.revokeAll(userId);
      record(adminId, "person.resetLink", "user", userId, { username: user.username });
      return { link };
    },
    recover(username) {
      const admins = users.list().filter((user) => user.admin);
      const [first] = admins;
      if (first === undefined) {
        throw new HubError(
          "conflict",
          "the hub is not set up yet; open it in a browser and enter the code from its log",
        );
      }
      if (username === undefined && admins.length > 1) {
        const names = admins.map((user) => user.username).join(", ");
        throw new HubError("conflict", `the hub has several admins, so name one of them: ${names}`);
      }
      const user = username === undefined ? first : users.byUsername(username);
      if (user === null) {
        throw new HubError("not_found", `nobody here is called "${username}"`);
      }
      if (!user.admin) {
        throw new HubError(
          "conflict",
          `"${user.username}" is not an admin; an admin can make their link on the Admin page`,
        );
      }
      const link = auth.issueLink(user.id, users.hasPassword(user.id) ? "reset" : "setup");
      record(SHELL, "person.recover", "user", user.id, { username: user.username });
      return { username: user.username, link };
    },
    async deletePerson(adminId, userId, confirm) {
      const user = users.get(userId);
      if (user === null) {
        throw refuse("person_gone");
      }
      if (userId === adminId) {
        throw refuse("delete_yourself");
      }
      keepOneAdmin(user);
      if (confirm !== user.username) {
        throw refuse("type_person", { name: user.username });
      }
      const blockers = spaces.personBlockers(userId);
      if (blockers.length > 0) {
        throw refuse("person_has_containers", { names: blockers.join(", ") });
      }
      auth.revokeAll(userId);
      auth.dropLinks(userId);
      users.lockOut(userId);
      const grants = fleet.grantsOf(userId);
      const list = sessions.ofUser(userId);
      const clean = async (): Promise<string[]> => {
        for (const grant of grants) {
          fleet.retireGrant(grant.id);
          sessions.markReadOnly(grant.id);
        }
        const abandoned = await Promise.all(
          list
            .filter((session) => runs.isLive(session.id))
            .map(async (session) =>
              (await runs.retire(session.id, STOP_WAIT_MS)) === "abandoned" ? session.grantId : null,
            ),
        );
        const running = await Promise.all(
          grants.map(async (grant) =>
            (await runs.settleGrant(grant.id, STOP_WAIT_MS)) && !abandoned.includes(grant.id)
              ? []
              : [grant.machineName],
          ),
        );
        const shells = await Promise.all(
          grants.map(async (grant) =>
            (await deps.terminals.settleGrant(grant.id)) ? [] : [grant.machineName],
          ),
        );
        const fromAccounts = await accounts.dropUser(userId);
        const fromSpaces = await spaces.dropPerson(userId);
        for (const session of list) {
          await sessions.purge(session.id);
        }
        return [...running.flat(), ...shells.flat(), ...fromSpaces.leftovers, ...fromAccounts.leftovers];
      };
      try {
        const left = await fleet.cleaning(
          grants.map((grant) => grant.id),
          clean,
        );
        db.transaction(() => {
          fleet.releasePerson(userId);
          users.remove(userId);
          record(adminId, "person.delete", "user", userId, {
            username: user.username,
            sessions: list.length,
          });
        })();
        return { leftovers: [...new Set(left)] };
      } catch (error) {
        record(adminId, "person.deleteFailed", "user", userId, {
          username: user.username,
          error: error instanceof Error ? error.message : String(error),
        });
        throw refuse("person_half_deleted", { name: user.username });
      }
    },
    preview(scope) {
      return spaces.preview({ kind: "admin", id: "preview" }, scope);
    },
    log(limit) {
      return recent.all(limit).map((row) => ({
        id: row.id,
        ts: row.ts,
        adminId: row.admin_id,
        action: row.action,
        targetKind: row.target_kind,
        targetId: row.target_id,
        detail: JSON.parse(row.detail),
      }));
    },
  };
}
