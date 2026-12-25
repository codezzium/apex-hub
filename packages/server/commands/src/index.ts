import type { ClaudeCommands, ClaudeUpdateResult } from "@apex-hub/protocol";
import { defineServerModule } from "@apex-hub/server-kernel";
import { RUNS } from "@apex-hub/server-runs";
import { SESSIONS } from "@apex-hub/server-sessions";
import { CLAUDE_UPDATES } from "@apex-hub/server-updates";
import { z } from "zod";

const Ref = z.strictObject({ sessionId: z.string().min(1).max(64) });
const ListInput = z.strictObject({ sessionId: z.string().min(1).max(64), probe: z.boolean().default(true) });

export const commandsModule = defineServerModule({
  manifest: {
    id: "commands",
    phase: 1,
    core: true,
    dependsOn: ["sessions", "runs", "updates"],
  },
  setup(ctx) {
    const sessions = ctx.services.use(SESSIONS);
    const runs = ctx.services.use(RUNS);
    const updates = ctx.services.use(CLAUDE_UPDATES);

    ctx.ops.register("list", {
      realm: "user",
      input: ListInput,
      handler: async (args, call): Promise<ClaudeCommands> => {
        const session = sessions.get(call.principal.id, args.sessionId);
        const known = runs.commands(session.grantId, session.cwd);
        if (known.commands !== null || !args.probe || runs.isLive(args.sessionId)) {
          return known;
        }
        await runs.probe(args.sessionId);
        return runs.commands(session.grantId, session.cwd);
      },
    });

    ctx.ops.register("updateClaude", {
      realm: "user",
      mutation: true,
      input: Ref,
      handler: (args, call): Promise<ClaudeUpdateResult> => {
        const session = sessions.get(call.principal.id, args.sessionId);
        return updates.updateGrant(session.grantId);
      },
    });
  },
});
