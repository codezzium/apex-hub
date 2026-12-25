import { type Language, LanguageSchema, readSettings, type UserSettings } from "@apex-hub/protocol";
import { callJson, type Fetcher } from "@apex-hub/web-sync";

export interface Me {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly locale: string;
  readonly admin: boolean;
  readonly settings: UserSettings;
}

export interface LinkInfo {
  readonly username: string;
  readonly displayName: string;
  readonly purpose: "setup" | "reset";
  readonly language?: Language;
}

export interface FirstRunInput {
  readonly code: string;
  readonly username: string;
  readonly displayName: string;
  readonly password: string;
}

export interface AuthApi {
  state(): Promise<Me | null>;
  needsFirstRun(): Promise<boolean>;
  firstRun(input: FirstRunInput): Promise<void>;
  login(username: string, password: string): Promise<void>;
  linkInfo(token: string): Promise<LinkInfo>;
  redeemLink(token: string, password: string): Promise<void>;
  changePassword(current: string, next: string): Promise<void>;
  logout(): Promise<void>;
}

function field(value: unknown, name: string): unknown {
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
    firstRun: async (input) => {
      await callJson(fetcher, "POST", "/api/auth/first-run", {
        code: input.code.trim(),
        username: input.username.trim(),
        password: input.password,
        ...(input.displayName.trim() === "" ? {} : { displayName: input.displayName.trim() }),
      });
    },
    login: async (username, password) => {
      await callJson(fetcher, "POST", "/api/auth/login", { username, password });
    },
    linkInfo: async (token) => {
      const value = await callJson(fetcher, "POST", "/api/auth/link/info", { token });
      const purpose = field(value, "purpose");
      return {
        username: String(field(value, "username") ?? ""),
        displayName: String(field(value, "displayName") ?? ""),
        purpose: purpose === "reset" ? "reset" : "setup",
        language: LanguageSchema.catch("system").parse(field(value, "language")),
      };
    },
    redeemLink: async (token, password) => {
      await callJson(fetcher, "POST", "/api/auth/link/use", { token, password });
    },
    changePassword: async (current, next) => {
      await callJson(fetcher, "POST", "/api/auth/password", { current, next });
    },
    logout: async () => {
      await callJson(fetcher, "POST", "/api/auth/logout", {});
    },
  };
}
