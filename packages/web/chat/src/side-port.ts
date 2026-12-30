import type { MachineFile } from "@apex-hub/protocol";
import {
  FilePatchSchema,
  MachineFileSchema,
  MachineFileViewSchema,
  WorkspaceSchema,
} from "@apex-hub/protocol";
import {
  type CommitLog,
  CommitLogSchema,
  type CommitView,
  CommitViewSchema,
  type Listing,
  ListingsSchema,
} from "@apex-hub/protocol/explorer";
import type { WorktreePort } from "./use-tree";

export type AskSession = (op: string, args?: object) => Promise<unknown>;

export interface SidePort extends WorktreePort {
  listing(folders: readonly string[]): Promise<readonly Listing[]>;
  commits(repo: string, skip: number): Promise<CommitLog>;
  commit(repo: string, commit: string): Promise<CommitView>;
  look(path: string): ReturnType<typeof MachineFileViewSchema.parseAsync>;
  offer(path: string): Promise<MachineFile>;
}

const made = new WeakMap<AskSession, SidePort>();

export function sidePort(ask: AskSession): SidePort {
  const known = made.get(ask);
  if (known !== undefined) {
    return known;
  }
  const port: SidePort = {
    list: async () => WorkspaceSchema.parse(await ask("sessions.worktree")),
    patch: async (asked) => FilePatchSchema.parse(await ask("sessions.patch", asked)),
    listing: async (folders) => ListingsSchema.parse(await ask("sessions.listing", { folders })).folders,
    commits: async (repo, skip) => CommitLogSchema.parse(await ask("sessions.commits", { repo, skip })),
    commit: async (repo, commit) => CommitViewSchema.parse(await ask("sessions.commit", { repo, commit })),
    look: async (path) => MachineFileViewSchema.parse(await ask("files.look", { path })),
    offer: async (path) => MachineFileSchema.parse(await ask("files.offer", { path })),
  };
  made.set(ask, port);
  return port;
}
