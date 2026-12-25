import { HubError, type Principal, refuse } from "@apex-hub/protocol";
import { z } from "zod";
import { type Auth, SESSION_MS, type SignedIn } from "./auth";
import { originProblem, originRefusal } from "./origin";
import { PASSWORD_MAX } from "./passwords";
import type { Settings } from "./settings";
import type { Users } from "./users";

export const COOKIE = "__Host-apex_u";
export const BROWSER_COOKIE = "__Host-apex_d";
const BROWSER_SECONDS = 180 * 86_400;
const MAX_BODY_BYTES = 16 * 1024;

const STATUS: Readonly<Record<string, number>> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  invalid: 400,
  conflict: 409,
  throttled: 429,
};

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (header === null) {
    return null;
  }
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      const value = part.slice(eq + 1).trim();
      return /^[A-Za-z0-9_-]{20,100}$/.test(value) ? value : null;
    }
  }
  return null;
}

export function sameOriginStrict(request: Request): boolean {
  return request.headers.get("origin") !== null && originProblem(request) === null;
}

export function cookiePrincipal(auth: Auth, request: Request): Principal | null {
  if (!sameOriginStrict(request)) {
    return null;
  }
  const token = readCookie(request, COOKIE);
  return token === null ? null : auth.principal(token);
}

function setCookie(signedIn: SignedIn): string {
  return `${COOKIE}=${signedIn.token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_MS / 1000)}`;
}

function setBrowserCookie(browser: string): string {
  return `${BROWSER_COOKIE}=${browser}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${BROWSER_SECONDS}`;
}

function clearCookie(): string {
  return `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

const Login = z.strictObject({ username: z.string().min(1).max(64), password: z.string().min(1).max(500) });
const FirstRun = z.strictObject({
  code: z.string().min(1).max(32),
  username: z.string().min(1).max(64),
  displayName: z.string().max(80).optional(),
  password: z.string().min(1).max(500),
});
const INVALID = { message: "missing or bad fields" };
const asInvalid = (error: HubError): HubError =>
  new HubError("invalid", INVALID.message, false, error.detail);
const badName = (): HubError => refuse("bad_username", {}, INVALID);
const tooLong = (): HubError => refuse("password_long", { max: PASSWORD_MAX }, INVALID);
const wrongCode = (): HubError => asInvalid(refuse("wrong_setup_code"));
const wrongSignIn = (): HubError => asInvalid(refuse("wrong_sign_in"));
const wrongPassword = (): HubError => asInvalid(refuse("wrong_password"));
const badLink = (): HubError => asInvalid(refuse("link_unknown"));

const LinkToken = z.strictObject({ token: z.string().min(20).max(100) });
const LinkUse = z.strictObject({ token: z.string().min(20).max(100), password: z.string().min(1).max(500) });
const Password = z.strictObject({ current: z.string().min(1).max(500), next: z.string().min(1).max(500) });

function fail(error: unknown): Response {
  if (error instanceof HubError) {
    return Response.json({ ok: false, err: error.toWire() }, { status: STATUS[error.code] ?? 500 });
  }
  return Response.json({ ok: false, err: new HubError("internal").toWire() }, { status: 500 });
}

async function smallText(request: Request, limit: number): Promise<string> {
  const tooLarge = new HubError("invalid", "the request is too large");
  if (Number(request.headers.get("content-length") ?? "0") > limit) {
    throw tooLarge;
  }
  if (request.body === null) {
    return "";
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > limit) {
      throw tooLarge;
    }
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString("utf8");
}

export function createAuthRoutes(
  auth: Auth,
  users: Users,
  fallback: (request: Request) => Promise<Principal | null> = async () => null,
  settings?: Settings,
): (request: Request, client?: string) => Promise<Response | null> {
  const userView = (id: string) => {
    const user = users.get(id);
    return user === null
      ? null
      : {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          locale: user.locale,
          admin: user.admin,
          ...(settings === undefined ? {} : { settings: settings.get(user.id) }),
        };
  };

  const body = async <T>(
    request: Request,
    schema: z.ZodType<T>,
    fields: Readonly<Record<string, () => HubError>> = {},
  ): Promise<T> => {
    const text = await smallText(request, MAX_BODY_BYTES);
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new HubError("invalid", "body must be JSON");
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      const field = parsed.error.issues.map((issue) => String(issue.path[0])).find((name) => name in fields);
      throw (
        (field === undefined ? undefined : fields[field]?.()) ??
        refuse("bad_input", {}, { message: "missing or bad fields" })
      );
    }
    return parsed.data;
  };

  const signedIn = (result: SignedIn): Response => {
    const headers = new Headers({ "set-cookie": setCookie(result) });
    headers.append("set-cookie", setBrowserCookie(result.browser));
    return Response.json({ ok: true, data: { user: userView(result.principal.id) } }, { headers });
  };

  return async (request, client) => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith("/api/auth/")) {
      return null;
    }
    const action = path.slice("/api/auth/".length);
    const agent = request.headers.get("user-agent");
    try {
      if (request.method === "GET" && action === "state") {
        const token = readCookie(request, COOKIE);
        const principal = (token === null ? null : auth.principal(token)) ?? (await fallback(request));
        return Response.json({
          ok: true,
          data: {
            user: principal === null ? null : userView(principal.id),
            firstRun: auth.firstRunCode() !== null,
          },
        });
      }
      if (request.method !== "POST") {
        return null;
      }
      if (!sameOriginStrict(request)) {
        throw originRefusal(originProblem(request) ?? "cross-origin");
      }
      if (action === "login") {
        const input = await body(request, Login, { username: wrongSignIn, password: wrongSignIn });
        const browser = readCookie(request, BROWSER_COOKIE);
        return signedIn(await auth.signIn(input.username, input.password, agent, client, browser));
      }
      if (action === "logout") {
        const token = readCookie(request, COOKIE);
        if (token !== null) {
          auth.signOut(token);
        }
        return Response.json({ ok: true, data: null }, { headers: { "set-cookie": clearCookie() } });
      }
      if (action === "first-run") {
        const input = await body(request, FirstRun, {
          username: badName,
          password: tooLong,
          code: wrongCode,
        });
        return signedIn(
          await auth.firstRun(
            input.code,
            {
              username: input.username.trim(),
              password: input.password,
              ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
            },
            agent,
            client,
          ),
        );
      }
      if (action === "link/info") {
        const input = await body(request, LinkToken, { token: badLink });
        const info = auth.linkInfo(input.token);
        if (info === null) {
          throw refuse("link_used");
        }
        const user = users.byUsername(info.username);
        const language = user === null || settings === undefined ? "system" : settings.get(user.id).language;
        return Response.json({ ok: true, data: { ...info, language } });
      }
      if (action === "link/use") {
        const input = await body(request, LinkUse, { token: badLink, password: tooLong });
        return signedIn(await auth.useLink(input.token, input.password, agent, client));
      }
      if (action === "password") {
        const token = readCookie(request, COOKIE);
        const principal = token === null ? null : auth.principal(token);
        if (principal === null) {
          throw refuse("signed_out");
        }
        const input = await body(request, Password, { next: tooLong, current: wrongPassword });
        const browser = await auth.changePassword(principal.id, input.current, input.next, token);
        return Response.json(
          { ok: true, data: null },
          { headers: { "set-cookie": setBrowserCookie(browser) } },
        );
      }
      return null;
    } catch (error) {
      return fail(error);
    }
  };
}
