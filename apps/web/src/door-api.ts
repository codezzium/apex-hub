import { type Language, LanguageSchema } from "@apex-hub/protocol";
import { callJson, type Fetcher } from "@apex-hub/web-sync";
import { field } from "./auth-api";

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

export interface DoorApi {
  firstRun(input: FirstRunInput): Promise<void>;
  login(username: string, password: string): Promise<void>;
  linkInfo(token: string): Promise<LinkInfo>;
  redeemLink(token: string, password: string): Promise<void>;
}

export function doorApi(fetcher: Fetcher): DoorApi {
  return {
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
  };
}
