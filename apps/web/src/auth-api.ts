import { readSettings, type UserSettings } from "@apex-hub/protocol";
import { callJson, type Fetcher } from "@apex-hub/web-sync";

export interface Me {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly locale: string;
  readonly admin: boolean;
  readonly settings: UserSettings;
}

export interface AuthApi {
  state(): Promise<Me | null>;
  needsFirstRun(): Promise<boolean>;
  changePassword(current: string, next: string): Promise<void>;
  logout(): Promise<void>;
}

export function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

function toMe(value: unknown): Me | null {
  const user = field(value, "user");
  const id = field(user, "id");
  const username = field(user, "username");
  const displayName = field(user, "displayName");
  const locale = field(user, "locale");
  return typeof id === "string" && typeof username === "string"
    ? {
        id,
        username,
        displayName: typeof displayName === "string" ? displayName : username,
        locale: typeof locale === "string" ? locale : "en",
        admin: field(user, "admin") === true,
        settings: readSettings(field(user, "settings")),
      }
    : null;
}

export function authApi(fetcher: Fetcher): AuthApi {
  return {
    state: async () => toMe(await callJson(fetcher, "GET", "/api/auth/state")),
    needsFirstRun: async () => field(await callJson(fetcher, "GET", "/api/auth/state"), "firstRun") === true,
    changePassword: async (current, next) => {
      await callJson(fetcher, "POST", "/api/auth/password", { current, next });
    },
    logout: async () => {
      await callJson(fetcher, "POST", "/api/auth/logout", {});
    },
  };
}
