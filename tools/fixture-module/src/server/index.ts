import { defineServerModule, HOOK_NAMES, type HookName } from "@apex-hub/server-kernel";
import { z } from "zod";
import { fixtureManifest } from "../manifest";
import itemsSql from "./0001-items.sql" with { type: "text" };

export const FIXTURE_HOST_SUFFIX = ".fixture.test";
export const FIXTURE_USER_HEADER = "x-fixture-user";

const ItemSchema = z.strictObject({ id: z.string().min(1), body: z.string().min(1) });

export const fixtureServerModule = defineServerModule({
  manifest: fixtureManifest,
  settings: z.strictObject({ greeting: z.string().min(1).default("hello") }),
  migrations: [{ version: 1, name: "items", sql: itemsSql }],
  setup(ctx) {
    const seen: HookName[] = [];
    const insert = ctx.db.query<unknown, [string, string]>(
      "INSERT INTO fixture_items (id, body) VALUES (?, ?)",
    );
    const count = ctx.db.query<{ n: number }, []>("SELECT count(*) AS n FROM fixture_items");

    ctx.ops.register("echo", {
      realm: "user",
      input: z.strictObject({ text: z.string() }),
      handler: (args, call) => ({ text: args.text, greeting: ctx.settings.greeting, by: call.principal.id }),
    });
    ctx.ops.register("items.add", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ body: z.string().min(1) }),
      handler: (args, call) => {
        insert.run(call.opId ?? "", args.body);
        return { id: call.opId };
      },
    });
    ctx.ops.register("items.count", {
      realm: "user",
      input: z.unknown(),
      handler: () => count.get()?.n ?? 0,
    });
    ctx.ops.register("hooks.seen", {
      realm: "user",
      input: z.unknown(),
      handler: () => [...seen],
    });
    ctx.ops.register("blobs.roundTrip", {
      realm: "user",
      input: z.strictObject({ sessionId: z.string(), text: z.string() }),
      handler: async (args) => {
        await ctx.blobs.put(args.sessionId, "note.txt", args.text);
        const back = await ctx.blobs.get(args.sessionId, "note.txt");
        return back === null ? null : new TextDecoder().decode(back);
      },
    });
    ctx.ops.register("admin.ping", {
      realm: "user",
      allow: (principal) => principal.id.startsWith("admin-"),
      input: z.unknown(),
      handler: () => "pong",
    });

    ctx.topics.register("items", { realm: "user", keyed: false, authorize: () => true });

    for (const hook of HOOK_NAMES) {
      ctx.hooks.on(hook, () => {
        seen.push(hook);
      });
    }

    ctx.hosts.register("preview", {
      match: (host) => host.endsWith(FIXTURE_HOST_SUFFIX),
      fetch: (request) => new Response(`fixture:${new URL(request.url).pathname}`),
    });

    ctx.auth.provider("header", {
      authenticate: (request) => {
        const id = request.headers.get(FIXTURE_USER_HEADER);
        return id === null || id === "" ? null : { realm: "user", id };
      },
    });
    ctx.auth.signInStep("check", { run: () => ({ ok: true }) });

    ctx.policy.action("share");
    ctx.policy.visibility("shared", (_viewer, session) => session.id.startsWith("shared-"));

    ctx.launch.hook("flag", () => ({ args: ["--fixture-flag"] }));

    ctx.importers.target("items", {
      record: ItemSchema,
      apply: async (record) => {
        insert.run(record.id, record.body);
      },
    });
  },
});
