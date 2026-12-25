import { SETTINGS_TOPIC, SettingsPatchSchema } from "@apex-hub/protocol";
import { defineServerModule } from "@apex-hub/server-kernel";
import { z } from "zod";
import { AUTH, createAuth } from "./auth";
import { cookiePrincipal } from "./http";
import usersSql from "./migrations/0001-users.sql" with { type: "text" };
import signInSql from "./migrations/0002-sign-in.sql" with { type: "text" };
import spacesSql from "./migrations/0003-spaces.sql" with { type: "text" };
import settingsSql from "./migrations/0004-settings.sql" with { type: "text" };
import adminsSql from "./migrations/0005-admins.sql" with { type: "text" };
import { createSettings, SETTINGS } from "./settings";
import { createSpaces, SPACES } from "./spaces";
import { createUsers, USERS } from "./users";

export * from "./auth";
export * from "./client";
export * from "./http";
export * from "./origin";
export * from "./passwords";
export * from "./settings";
export * from "./spaces";
export * from "./users";

export const identityModule = defineServerModule({
  manifest: { id: "identity", phase: 1, core: true, dependsOn: [] },
  migrations: [
    { version: 1, name: "users", sql: usersSql },
    { version: 2, name: "sign-in", sql: signInSql },
    { version: 3, name: "spaces", sql: spacesSql },
    { version: 4, name: "settings", sql: settingsSql },
    { version: 5, name: "admins", sql: adminsSql },
  ],
  setup(ctx) {
    const spaces = createSpaces(ctx.db, () => ctx.clock.now());
    ctx.services.provide(SPACES, spaces);
    const users = createUsers(
      ctx.db,
      () => ctx.clock.now(),
      (userId) => spaces.personal(userId),
    );
    ctx.services.provide(USERS, users);
    const auth = createAuth({
      db: ctx.db,
      users,
      now: () => ctx.clock.now(),
      revoked: (userId) => {
        void ctx.hooks.emit("principalRevoked", { realm: "user", principalId: userId });
      },
    });
    ctx.services.provide(AUTH, auth);
    const settings = createSettings(ctx.db, () => ctx.clock.now());
    ctx.services.provide(SETTINGS, settings);
    ctx.topics.register(SETTINGS_TOPIC, { realm: "user", keyed: false, authorize: () => true });
    ctx.ops.register("settings", {
      realm: "user",
      input: z.strictObject({}),
      handler: (_args, call) => settings.get(call.principal.id),
    });
    ctx.ops.register("changeSettings", {
      realm: "user",
      mutation: true,
      input: SettingsPatchSchema,
      handler: (patch, call) => {
        const next = settings.change(call.principal.id, patch);
        void ctx.hooks.emit("settingsChanged", { userId: call.principal.id });
        return next;
      },
    });
    ctx.auth.provider("cookie", { authenticate: (request) => cookiePrincipal(auth, request) });
    ctx.lifecycle.onStart(() => {
      const code = auth.firstRunCode();
      if (code !== null) {
        ctx.log.warn(`first run: open this hub in a browser and enter the code ${code}`);
      }
    });
  },
});
