import { FOLDERS_AT_ONCE } from "@apex-hub/protocol/explorer";
import type { ModuleContext } from "@apex-hub/server-kernel";
import { z } from "zod";
import type { Asks, Place } from "./asks";

const Id = z.string().min(1).max(64);
const Ref = z.strictObject({ sessionId: Id });
const AtServer = Ref.extend({ server: z.string().min(1).max(200) });
const AtMessage = Ref.extend({ messageId: Id });
const Path = z.string().min(1).max(4096);
const RepoName = z.string().max(4096).default("");
const Hash = z.string().max(64);

export function registerAsks(
  ops: ModuleContext<unknown>["ops"],
  asks: Asks,
  placeOf: (userId: string, sessionId: string) => Place,
): void {
  ops.register("mcp", {
    realm: "user",
    input: Ref,
    handler: ({ sessionId }, { principal }) => asks.mcp(placeOf(principal.id, sessionId)),
  });
  ops.register("mcpReconnect", {
    realm: "user",
    mutation: true,
    input: AtServer,
    handler: ({ sessionId, server }, { principal }) =>
      asks.mcpReconnect(placeOf(principal.id, sessionId), server),
  });
  ops.register("mcpToggle", {
    realm: "user",
    mutation: true,
    input: AtServer.extend({ on: z.boolean() }),
    handler: ({ sessionId, server, on }, { principal }) =>
      asks.mcpToggle(placeOf(principal.id, sessionId), server, on),
  });
  ops.register("mcpSignIn", {
    realm: "user",
    mutation: true,
    input: AtServer,
    handler: ({ sessionId, server }, { principal }) =>
      asks.mcpSignIn(placeOf(principal.id, sessionId), server),
  });
  ops.register("mcpSignInDone", {
    realm: "user",
    mutation: true,
    input: AtServer.extend({ address: z.string().min(1).max(10_000) }),
    handler: ({ sessionId, server, address }, { principal }) =>
      asks.mcpSignInDone(placeOf(principal.id, sessionId), server, address),
  });
  ops.register("files", {
    realm: "user",
    input: Ref.extend({ query: z.string().max(400) }),
    handler: ({ sessionId, query }, { principal }) => asks.files(placeOf(principal.id, sessionId), query),
  });
  ops.register("taskOutput", {
    realm: "user",
    input: Ref.extend({ taskId: z.string().min(1).max(200) }),
    handler: ({ sessionId, taskId }, { principal }) =>
      asks.taskOutput(placeOf(principal.id, sessionId), taskId),
  });
  ops.register("toBackground", {
    realm: "user",
    mutation: true,
    input: Ref.extend({ toolUseId: z.string().min(1).max(200) }),
    handler: ({ sessionId, toolUseId }, { principal }) =>
      asks.toBackground(placeOf(principal.id, sessionId), toolUseId),
  });
  ops.register("rewindPreview", {
    realm: "user",
    input: AtMessage,
    handler: ({ sessionId, messageId }, { principal }) =>
      asks.rewindPreview(placeOf(principal.id, sessionId), messageId),
  });
  ops.register("rewind", {
    realm: "user",
    mutation: true,
    input: AtMessage.extend({ mark: z.string().min(1).max(64) }),
    handler: ({ sessionId, messageId, mark }, { principal }) =>
      asks.rewind(placeOf(principal.id, sessionId), messageId, mark),
  });
  ops.register("worktree", {
    realm: "user",
    input: Ref,
    handler: ({ sessionId }, { principal }) => asks.worktree(placeOf(principal.id, sessionId)),
  });
  ops.register("patch", {
    realm: "user",
    input: Ref.extend({
      repo: RepoName,
      commit: Hash.nullable().default(null),
      path: Path,
      from: Path.nullable().default(null),
      whole: z.boolean().default(false),
    }),
    handler: ({ sessionId, ...asked }, { principal }) => asks.patch(placeOf(principal.id, sessionId), asked),
  });
  ops.register("listing", {
    realm: "user",
    input: Ref.extend({ folders: z.array(z.string().max(4096)).min(1).max(FOLDERS_AT_ONCE) }),
    handler: ({ sessionId, folders }, { principal }) =>
      asks.listing(placeOf(principal.id, sessionId), folders),
  });
  ops.register("commits", {
    realm: "user",
    input: Ref.extend({ repo: RepoName, skip: z.number().int().min(0).max(1_000_000).default(0) }),
    handler: ({ sessionId, repo, skip }, { principal }) =>
      asks.commits(placeOf(principal.id, sessionId), repo, skip),
  });
  ops.register("commit", {
    realm: "user",
    input: Ref.extend({ repo: RepoName, commit: Hash }),
    handler: ({ sessionId, repo, commit }, { principal }) =>
      asks.commit(placeOf(principal.id, sessionId), repo, commit),
  });
}
