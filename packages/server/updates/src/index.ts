import { FLEET } from "@apex-hub/server-fleet";
import { SPACES, USERS } from "@apex-hub/server-identity";
import { defineServerModule } from "@apex-hub/server-kernel";
import { RUNS } from "@apex-hub/server-runs";
import { z } from "zod";
import { CLAUDE_UPDATES, createClaudeUpdater, fetchLatestClaude, type UpdaterStatus } from "./updater";

export * from "./updater";

export interface UpdatesView extends UpdaterStatus {
  readonly everyMinutes: number | null;
}

const FIRST_ROUND_MS = 5 * 60_000;

export const updatesModule = defineServerModule({
  manifest: {
    id: "updates",
    phase: 1,
    core: true,
    dependsOn: ["identity", "fleet", "runs"],
  },
  settings: z.strictObject({
    claudeUpdateMinutes: z.number().min(0).max(1440).default(60),
  }),
  setup(ctx) {
    const users = ctx.services.use(USERS);
    const spaces = ctx.services.use(SPACES);
    const runs = ctx.services.use(RUNS);
    const updater = createClaudeUpdater({
      fleet: ctx.services.use(FLEET),
      command: () => runs.command(),
      latest: () => fetchLatestClaude(),
      now: () => ctx.clock.now(),
      log: ctx.log,
      changed: (grants) => {
        const userIds = new Set<string>();
        for (const grant of grants) {
          runs.wake(grant.id);
          userIds.add(grant.userId);
          for (const member of spaces.members(grant.spaceId)) {
            if (member.status === "active") {
              userIds.add(member.userId);
            }
          }
        }
        void ctx.hooks.emit("spacesChanged", { userIds: [...userIds] });
      },
    });
    ctx.services.provide(CLAUDE_UPDATES, updater);

    const op = <I, O>(
      name: string,
      input: z.ZodType<I>,
      handler: (args: I) => O,
      mutation: boolean,
    ): void => {
      ctx.ops.register(name, {
        realm: "user",
        allow: (principal) => users.get(principal.id)?.admin === true,
        mutation,
        input,
        handler: (args) => handler(args),
      });
    };
    const everyMs =
      ctx.settings.claudeUpdateMinutes > 0
        ? Math.max(60_000, ctx.settings.claudeUpdateMinutes * 60_000)
        : null;
    const view = (): UpdatesView => ({
      ...updater.status(),
      everyMinutes: everyMs === null ? null : everyMs / 60_000,
    });
    op("status", z.strictObject({}), view, false);
    op(
      "check",
      z.strictObject({}),
      () => {
        void updater.round({ force: true });
        return view();
      },
      true,
    );

    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const schedule = (delay: number): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (stopped || everyMs === null) {
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        updater
          .round()
          .catch((error: unknown) => ctx.log.error("claude update round failed", { error }))
          .finally(() => schedule(everyMs));
      }, delay);
      timer.unref?.();
    };
    ctx.lifecycle.onStart(() => {
      if (everyMs !== null) {
        schedule(Math.min(FIRST_ROUND_MS, everyMs));
      }
    });
    ctx.lifecycle.onStop(() => {
      stopped = true;
      schedule(0);
    });
  },
});
