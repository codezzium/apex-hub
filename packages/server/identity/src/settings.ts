import { readSettings, type SettingsPatch, type UserSettings } from "@apex-hub/protocol";
import { type ServiceKey, serviceKey } from "@apex-hub/server-kernel";
import type { Database } from "@apex-hub/server-store";
import { z } from "zod";

const LastChoicesSchema = z.object({
  model: z.string().nullable().catch(null),
  effort: z.string().nullable().catch(null),
  ultracode: z.boolean().nullable().catch(null),
  permissionMode: z.string().nullable().catch(null),
});
export type LastChoices = Readonly<z.infer<typeof LastChoicesSchema>>;

const LAST = "last";

export interface Settings {
  get(userId: string): UserSettings;
  change(userId: string, patch: SettingsPatch): UserSettings;
  last(userId: string): LastChoices;
  remember(userId: string, chosen: Partial<LastChoices>): void;
}

export const SETTINGS: ServiceKey<Settings> = serviceKey<Settings>("identity", "settings");

export function createSettings(db: Database, now: () => number): Settings {
  const rows = db.query<{ key: string; value: string }, [string]>(
    "SELECT key, value FROM user_settings WHERE user_id = ?",
  );
  const upsert = db.query<unknown, [string, string, string, number]>(
    "INSERT INTO user_settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  );
  const stored = (userId: string): Record<string, unknown> => {
    const values: Record<string, unknown> = {};
    for (const row of rows.all(userId)) {
      try {
        values[row.key] = JSON.parse(row.value);
      } catch {
        values[row.key] = null;
      }
    }
    return values;
  };
  const get = (userId: string): UserSettings => readSettings(stored(userId));
  const last = (userId: string): LastChoices => {
    const value = stored(userId)[LAST];
    return LastChoicesSchema.parse(typeof value === "object" && value !== null ? value : {});
  };
  return {
    get,
    last,
    remember(userId, chosen) {
      const known = Object.entries(chosen).filter(([, value]) => value !== undefined);
      if (known.length > 0) {
        const next = { ...last(userId), ...Object.fromEntries(known) };
        upsert.run(userId, LAST, JSON.stringify(next), now());
      }
    },
    change(userId, patch) {
      const at = now();
      db.transaction(() => {
        for (const [key, value] of Object.entries(patch)) {
          if (value !== undefined) {
            upsert.run(userId, key, JSON.stringify(value), at);
          }
        }
      })();
      return get(userId);
    },
  };
}
