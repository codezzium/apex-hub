import { type FoundMessage, type FoundMessages, refuse } from "@apex-hub/protocol";
import { HISTORY_BUDGET, JOURNAL } from "@apex-hub/server-journal";
import { defineServerModule } from "@apex-hub/server-kernel";
import { SESSIONS } from "@apex-hub/server-sessions";
import { z } from "zod";
import { createIndexer } from "./indexer";
import searchSql from "./migrations/0001-search.sql" with { type: "text" };
import { localShelf, remoteShelf } from "./shelf";
import { snippet, termsOf } from "./words";

export * from "./indexer";
export * from "./said";
export * from "./shelf";
export * from "./words";

const SEARCH_COST = 200;
const COST_PER_MS = 20;
const AT_ONCE_MS = 8;
const QUERY_CHARS = 200;
const HITS = 40;

export const searchModule = defineServerModule({
  manifest: { id: "search", phase: 2, core: true, dependsOn: ["journal", "sessions"] },
  migrations: [{ version: 1, name: "search", sql: searchSql }],
  async setup(ctx) {
    const sessions = ctx.services.use(SESSIONS);
    const budget = ctx.services.use(HISTORY_BUDGET);
    const { remote } = ctx.store;
    const shelf = remote === null ? localShelf(ctx.db) : await remoteShelf(remote);
    const indexer = createIndexer({
      db: ctx.db,
      journal: ctx.services.use(JOURNAL),
      shelf,
      ownerOf: (sessionId) => sessions.peek(sessionId)?.userId ?? null,
      warn: (message, detail) => ctx.log.warn(message, detail),
    });
    ctx.hooks.on("journalCommitted", ({ sessionId }) => indexer.touch(sessionId));
    ctx.hooks.on("sessionChanged", ({ sessionId, change }) => {
      if (change === "deleted") {
        indexer.forget(sessionId);
      } else if (change === "created") {
        indexer.touch(sessionId);
      }
    });
    ctx.lifecycle.onStart(() => indexer.catchUp(sessions.ids()));
    ctx.lifecycle.onStop(() => indexer.stop());
    ctx.ops.register("messages", {
      realm: "user",
      input: z.strictObject({ text: z.string().max(QUERY_CHARS) }),
      handler: async ({ text }, call): Promise<FoundMessages> => {
        const person = call.principal.id;
        const terms = termsOf(text);
        if (terms.length === 0) {
          return { hits: [], more: false, behind: false };
        }
        if (!budget.spend(person, SEARCH_COST)) {
          throw refuse("history_busy");
        }
        let since = performance.now();
        const breathe = async <T>(next?: T | Promise<T>): Promise<T | undefined> => {
          budget.spend(person, Math.ceil((performance.now() - since) * COST_PER_MS));
          const value = await (next ?? Bun.sleep(0).then(() => undefined));
          since = performance.now();
          return value;
        };
        const rows = (await breathe(shelf.find(person, terms, HITS + 1))) ?? [];
        const hits: FoundMessage[] = [];
        for (const { session_id, seq, ts, role, body } of rows.slice(0, HITS)) {
          const session = sessions.peek(session_id);
          if (session !== null && session.userId === person) {
            hits.push({
              sessionId: session_id,
              seq,
              at: ts,
              role,
              title: session.title,
              spaceId: session.spaceId,
              machine: session.machineName,
              cwd: session.cwd,
              archived: session.archived,
              parts: snippet(body, terms),
            });
          }
          if (performance.now() - since > AT_ONCE_MS) {
            await breathe();
          }
        }
        await breathe();
        return { hits, more: rows.length > HITS, behind: indexer.behind() };
      },
    });
  },
});
