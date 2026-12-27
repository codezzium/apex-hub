import {
  PREVIEW_DAYS,
  PREVIEW_PATH_CHARS,
  PREVIEW_PATTERN_CHARS,
  PREVIEW_PATTERNS_MAX,
} from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { defineServerModule } from "@apex-hub/server-kernel";
import { SESSIONS } from "@apex-hub/server-sessions";
import { z } from "zod";
import { previewAddress } from "./address";
import previewsSql from "./migrations/0001-previews.sql" with { type: "text" };
import { createPreviews } from "./previews";
import { createPreviewStore } from "./store";

export * from "./address";
export * from "./learned";
export * from "./previews";
export * from "./proxy";
export * from "./relay";
export * from "./rules";
export * from "./store";
export * from "./viewers";

const Id = z.string().min(1).max(64);
const Here = z.string().max(300);
const Link = z.string().min(1).max(PREVIEW_PATH_CHARS);
const Spot = { sessionId: Id, link: Link, here: Here };
const Pattern = z
  .string()
  .min(1)
  .max(PREVIEW_PATTERN_CHARS)
  .refine((text) => !/\p{Cc}/u.test(text), "a pattern holds no control characters");
const Patterns = z.array(Pattern).min(1).max(PREVIEW_PATTERNS_MAX);

const ShareInput = z.strictObject({
  ...Spot,
  wish: z.discriminatedUnion("scope", [
    z.strictObject({ scope: z.literal("page"), mark: z.string().max(40) }),
    z.strictObject({ scope: z.literal("pattern"), regex: z.boolean(), patterns: Patterns }),
    z.strictObject({ scope: z.literal("site") }),
  ]),
  days: z.union([z.literal(PREVIEW_DAYS[0]), z.literal(PREVIEW_DAYS[1]), z.null()]),
});

const NOTE =
  "This session is shown in a web hub, and the user cannot open 127.0.0.1 or localhost on this machine from their browser. When you start a web server, let it listen on 127.0.0.1 and give the user its address as a link like http://127.0.0.1:8090/page; the hub turns such links in your messages into links that open for the user. Use a port from 1024 up, plain http, and no public tunnels.";

export const previewsModule = defineServerModule({
  manifest: { id: "previews", phase: 2, core: true, dependsOn: ["fleet", "sessions"] },
  settings: z.strictObject({ address: z.string().max(300).default("") }),
  migrations: [{ version: 1, name: "previews", sql: previewsSql }],
  setup(ctx) {
    const fleet = ctx.services.use(FLEET);
    const sessions = ctx.services.use(SESSIONS);
    const previews = createPreviews({
      address: previewAddress(ctx.settings.address),
      store: createPreviewStore(ctx.db, () => ctx.clock.now()),
      now: () => ctx.clock.now(),
      newId: () => crypto.randomUUID(),
      grant: (grantId) => fleet.grant(grantId),
      hostOf: (machineId) => fleet.machine(machineId)?.hostName ?? null,
      grantOfSession: (userId, sessionId) => sessions.get(userId, sessionId).grantId,
      transport: (grantId) => fleet.transportFor(grantId),
    });
    ctx.ops.register("state", {
      realm: "user",
      input: z.strictObject({ sessionId: Id, here: Here }),
      handler: ({ sessionId, here }, { principal }) => previews.state(principal.id, sessionId, here),
    });
    ctx.ops.register("open", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ link: Link, asked: z.boolean(), here: Here }),
      handler: ({ link, asked, here }, { principal }) => previews.open(principal.id, link, asked, here),
    });
    ctx.ops.register("page", {
      realm: "user",
      input: z.strictObject(Spot),
      handler: (spot, { principal }) => previews.page(principal.id, spot),
    });
    ctx.ops.register("trial", {
      realm: "user",
      input: z.strictObject({ ...Spot, regex: z.boolean(), patterns: Patterns }),
      handler: ({ regex, patterns, ...spot }, { principal }) =>
        previews.trial(principal.id, spot, { regex, patterns }),
    });
    ctx.ops.register("share", {
      realm: "user",
      mutation: true,
      input: ShareInput,
      handler: ({ wish, days, ...spot }, { principal }) => previews.share(principal.id, spot, wish, days),
    });
    ctx.ops.register("close", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ id: Id }),
      handler: ({ id }, { principal }) => previews.close(principal.id, id),
    });
    ctx.hosts.register("site", { match: previews.match, fetch: previews.serve });
    ctx.launch.hook("note", ({ grantId }) =>
      previews.reaches(grantId) ? { args: ["--append-system-prompt", NOTE] } : undefined,
    );
    ctx.hooks.on("principalRevoked", ({ principalId }) => previews.forgetUser(principalId));
    ctx.hooks.on("grantRemoved", ({ grantId }) => previews.forgetGrant(grantId));
    ctx.hooks.on("sessionChanged", ({ sessionId, change }) => {
      if (change === "deleted") {
        previews.forgetSession(sessionId);
      }
    });
    ctx.lifecycle.onStop(() => previews.stop());
  },
});
