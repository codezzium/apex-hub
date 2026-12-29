import { MACHINE_PATH_CHARS } from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { defineServerModule } from "@apex-hub/server-kernel";
import { RUNS } from "@apex-hub/server-runs";
import { SESSIONS } from "@apex-hub/server-sessions";
import { z } from "zod";
import { createFiles } from "./files";
import { sendTool } from "./send";

export * from "./files";
export * from "./media";
export * from "./reader";

const Path = z
  .string()
  .min(1)
  .max(MACHINE_PATH_CHARS)
  .refine((path) => !/\p{Cc}/u.test(path), "a path holds no control characters");
const Input = z.strictObject({
  sessionId: z.string().min(1).max(64),
  path: Path,
  beside: Path.optional(),
});

export const filesModule = defineServerModule({
  manifest: { id: "files", phase: 1, core: true, dependsOn: ["fleet", "runs", "sessions"] },
  setup(ctx) {
    const fleet = ctx.services.use(FLEET);
    const sessions = ctx.services.use(SESSIONS);
    const files = createFiles({
      now: () => ctx.clock.now(),
      newId: () => crypto.randomUUID(),
      placeOf: (userId, sessionId) => {
        const { cwd, grant } = sessions.placeOf(userId, sessionId);
        return { cwd, grantId: grant.id, who: { machine: grant.machineName, user: grant.osUser } };
      },
      transport: (grantId) => fleet.transportFor(grantId),
    });
    ctx.ops.register("look", {
      realm: "user",
      input: Input,
      handler: ({ sessionId, path, beside }, { principal }) =>
        files.look(principal.id, sessionId, path, beside),
    });
    ctx.ops.register("offer", {
      realm: "user",
      input: Input,
      handler: ({ sessionId, path, beside }, { principal }) =>
        files.offer(principal.id, sessionId, path, beside),
    });
    ctx.files.register({ realm: "user", serve: (principal, id, ask) => files.serve(principal.id, id, ask) });
    ctx.services.use(RUNS).offerTool(
      sendTool(({ grantId, cwd }, path) => {
        const { machineName = "?", osUser = "?" } = fleet.grant(grantId) ?? {};
        return files.check({ cwd, grantId, who: { machine: machineName, user: osUser } }, path);
      }),
    );
    ctx.lifecycle.onStop(() => files.stop());
  },
});
