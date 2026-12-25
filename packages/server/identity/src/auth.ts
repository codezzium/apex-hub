import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { type Principal, refuse } from "@apex-hub/protocol";
import { type ServiceKey, serviceKey } from "@apex-hub/server-kernel";
import type { Database } from "@apex-hub/server-store";
import { PROXY_CLIENT } from "./client";
import { hashPassword, passwordProblem, verifyPassword } from "./passwords";
import { type Budget, budgetKey, clientBudgetKey, createThrottle } from "./throttle";
import { createTurnstile } from "./turnstile";
import { isUsername, type Users } from "./users";

export const SESSION_MS = 30 * 86_400_000;
const TOUCH_MS = 3_600_000;
const LINK_MS = 72 * 3_600_000;
const CLIENT_TRIES = 5;
const CLIENT_FORGIVE_MS = 15 * 60_000;
const SHARED_TRIES = 50;
const SHARED_FORGIVE_MS = 5 * 60_000;
const ADDRESS_TRIES = 30;
const ADDRESS_FORGIVE_MS = 60_000;
const PROXY_TRIES = 300;
const PROXY_FORGIVE_MS = 5000;
const CHECKS = { atOnce: 3, perClient: 8, waiting: 200 };
const KNOWN_CHECKS = { atOnce: 1, perClient: 8, waiting: 200 };
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const BROWSER_ID_BYTES = 16;
const BROWSER_ID_CHARS = 22;

export interface SignedIn {
  readonly token: string;
  readonly principal: Principal;
  readonly expiresAt: number;
  readonly browser: string;
}

export interface FirstRunInput {
  readonly username: string;
  readonly displayName?: string;
  readonly password: string;
}

export interface LinkInfo {
  readonly username: string;
  readonly displayName: string;
  readonly purpose: "setup" | "reset";
}

export interface Auth {
  firstRunCode(): string | null;
  firstRun(code: string, input: FirstRunInput, userAgent: string | null, client?: string): Promise<SignedIn>;
  signIn(
    username: string,
    password: string,
    userAgent: string | null,
    client?: string,
    browser?: string | null,
  ): Promise<SignedIn>;
  signOut(token: string): void;
  principal(token: string): Principal | null;
  issueLink(userId: string, purpose: "setup" | "reset"): string;
  linkInfo(token: string): LinkInfo | null;
  useLink(token: string, password: string, userAgent: string | null, client?: string): Promise<SignedIn>;
  changePassword(userId: string, current: string, next: string, keepToken: string | null): Promise<string>;
  revokeAll(userId: string): void;
  dropLinks(userId: string): void;
}

export const AUTH: ServiceKey<Auth> = serviceKey<Auth>("identity", "auth");

interface SessionRow {
  readonly realm: string;
  readonly principal_id: string;
  readonly expires_at: number;
  readonly last_seen_at: number;
}

interface LinkRow {
  readonly user_id: string;
  readonly purpose: "setup" | "reset";
  readonly expires_at: number;
  readonly used_at: number | null;
}

export interface AuthDeps {
  readonly db: Database;
  readonly users: Users;
  readonly now: () => number;
  readonly revoked: (userId: string) => void;
}

export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

function newCode(): string {
  const chars = Array.from({ length: 8 }, () => CODE_ALPHABET.charAt(randomInt(CODE_ALPHABET.length)));
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

function sameText(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

function browserMac(browserId: string, userId: string, stored: string): string {
  return createHmac("sha256", `known-browser:${userId}:${stored}`).update(browserId).digest("base64url");
}

function newBrowser(userId: string, stored: string): string {
  const browserId = randomBytes(BROWSER_ID_BYTES).toString("base64url");
  return `${browserId}${browserMac(browserId, userId, stored)}`;
}

function knownBrowser(browser: string, userId: string | null, stored: string | null): string | null {
  const browserId = browser.slice(0, BROWSER_ID_CHARS);
  const mac = browser.slice(BROWSER_ID_CHARS);
  const same = sameText(mac, browserMac(browserId, userId ?? "", stored ?? ""));
  return same && userId !== null && stored !== null ? browserId : null;
}

function signInKey(username: string): string {
  return `user:${username.toLowerCase()}`;
}

export function createAuth(deps: AuthDeps): Auth {
  const { db, users, now } = deps;
  const insertSession = db.query<unknown, [string, string, string, number, number, number, string | null]>(
    "INSERT INTO login_sessions (token_hash, realm, principal_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const sessionOf = db.query<SessionRow, [string]>(
    "SELECT realm, principal_id, expires_at, last_seen_at FROM login_sessions WHERE token_hash = ? AND realm = 'user'",
  );
  const touchSession = db.query<unknown, [number, number, string]>(
    "UPDATE login_sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?",
  );
  const dropSession = db.query<unknown, [string]>("DELETE FROM login_sessions WHERE token_hash = ?");
  const dropAll = db.query<unknown, [string]>(
    "DELETE FROM login_sessions WHERE realm = 'user' AND principal_id = ?",
  );
  const dropOthers = db.query<unknown, [string, string]>(
    "DELETE FROM login_sessions WHERE realm = 'user' AND principal_id = ? AND token_hash <> ?",
  );
  const dropLinks = db.query<unknown, [string]>(
    "DELETE FROM setup_links WHERE user_id = ? AND used_at IS NULL",
  );
  const insertLink = db.query<unknown, [string, string, string, number, number]>(
    "INSERT INTO setup_links (token_hash, user_id, purpose, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
  );
  const linkOf = db.query<LinkRow, [string]>(
    "SELECT user_id, purpose, expires_at, used_at FROM setup_links WHERE token_hash = ?",
  );
  const claimLink = db.query<unknown, [number, string, number]>(
    "UPDATE setup_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
  );

  let code: string | null = users.adminCount() === 0 ? newCode() : null;
  const throttle = createThrottle(now);

  const addressBudget = (client: string): Budget =>
    client.startsWith(PROXY_CLIENT)
      ? { key: clientBudgetKey(PROXY_CLIENT), free: PROXY_TRIES, forgiveMs: PROXY_FORGIVE_MS }
      : { key: clientBudgetKey(client), free: ADDRESS_TRIES, forgiveMs: ADDRESS_FORGIVE_MS };
  const budgets = (name: string, client: string): readonly Budget[] => [
    { key: budgetKey(name, client), free: CLIENT_TRIES, forgiveMs: CLIENT_FORGIVE_MS },
    { key: budgetKey(name, null), free: SHARED_TRIES, forgiveMs: SHARED_FORGIVE_MS },
    addressBudget(client),
  ];
  const knownBudgets = (name: string, client: string, browserId: string): readonly Budget[] => [
    { key: budgetKey(name, `browser:${browserId}`), free: CLIENT_TRIES, forgiveMs: CLIENT_FORGIVE_MS },
    addressBudget(client),
  ];
  const checks = createTurnstile(CHECKS);
  const knownChecks = createTurnstile(KNOWN_CHECKS);

  const open = (userId: string, userAgent: string | null): SignedIn => {
    const token = newToken();
    const at = now();
    const expiresAt = at + SESSION_MS;
    insertSession.run(tokenHash(token), "user", userId, at, expiresAt, at, userAgent?.slice(0, 300) ?? null);
    return {
      token,
      principal: { realm: "user", id: userId },
      expiresAt,
      browser: newBrowser(userId, users.passwordHash(userId) ?? ""),
    };
  };

  const checkPassword = (password: string): void => {
    const problem = passwordProblem(password);
    if (problem !== null) {
      throw problem;
    }
  };

  const revokeAll = (userId: string): void => {
    dropAll.run(userId);
    deps.revoked(userId);
  };

  return {
    firstRunCode() {
      return code;
    },
    async firstRun(given, input, userAgent, client = "unknown") {
      const current = code;
      if (current === null || users.adminCount() > 0) {
        throw refuse("already_set_up");
      }
      const attempt = throttle.begin(budgets("first-run", client));
      if (!sameText(given.trim().toUpperCase(), current)) {
        throw refuse("wrong_setup_code");
      }
      attempt.passed();
      if (!isUsername(input.username)) {
        throw refuse("bad_username");
      }
      if (users.byUsername(input.username) !== null) {
        throw refuse("username_taken", { name: input.username });
      }
      checkPassword(input.password);
      const hash = await hashPassword(input.password);
      const displayName = input.displayName?.trim() ?? "";
      const id = db.transaction(() => {
        if (users.adminCount() > 0) {
          throw refuse("already_set_up");
        }
        const user = users.create({
          username: input.username,
          ...(displayName === "" ? {} : { displayName: displayName.slice(0, 80) }),
        });
        users.setPasswordHash(user.id, hash);
        users.setAdmin(user.id, true);
        return user.id;
      })();
      code = null;
      return open(id, userAgent);
    },
    async signIn(username, password, userAgent, client = "unknown", browser = null) {
      const user = users.byUsername(username);
      const id = user?.id ?? null;
      const stored = user === null ? null : users.passwordHash(user.id);
      const known = browser === null ? null : knownBrowser(browser, id, stored);
      const name = signInKey(username);
      const attempt = throttle.begin(
        known === null ? budgets(name, client) : knownBudgets(name, client, known),
      );
      const check = (): Promise<boolean> => verifyPassword(password, stored);
      const ok = await (known === null ? checks.pass(client, check) : knownChecks.pass(known, check));
      if (!ok || id === null || users.passwordHash(id) !== stored) {
        throw refuse("wrong_sign_in");
      }
      attempt.passed();
      return open(id, userAgent);
    },
    signOut(token) {
      const hash = tokenHash(token);
      const row = sessionOf.get(hash);
      dropSession.run(hash);
      if (row !== null) {
        deps.revoked(row.principal_id);
      }
    },
    principal(token) {
      const hash = tokenHash(token);
      const row = sessionOf.get(hash);
      if (row === null) {
        return null;
      }
      const at = now();
      if (row.expires_at <= at || users.get(row.principal_id) === null) {
        dropSession.run(hash);
        return null;
      }
      if (at - row.last_seen_at > TOUCH_MS) {
        touchSession.run(at, at + SESSION_MS, hash);
      }
      return { realm: "user", id: row.principal_id };
    },
    issueLink(userId, purpose) {
      if (users.get(userId) === null) {
        throw refuse("person_gone");
      }
      const token = newToken();
      const at = now();
      db.transaction(() => {
        dropLinks.run(userId);
        insertLink.run(tokenHash(token), userId, purpose, at, at + LINK_MS);
      })();
      return token;
    },
    linkInfo(token) {
      const row = linkOf.get(tokenHash(token));
      if (row === null || row.used_at !== null || row.expires_at <= now()) {
        return null;
      }
      const user = users.get(row.user_id);
      return user === null
        ? null
        : { username: user.username, displayName: user.displayName, purpose: row.purpose };
    },
    async useLink(token, password, userAgent, client = "unknown") {
      checkPassword(password);
      const hash = tokenHash(token);
      const row = linkOf.get(hash);
      if (row === null) {
        throw refuse("link_unknown");
      }
      if (row.used_at !== null || row.expires_at <= now()) {
        throw refuse("link_used");
      }
      const hashed = await checks.pass(client, () => hashPassword(password));
      const at = now();
      const claimed = claimLink.run(at, hash, at);
      if (claimed.changes !== 1) {
        throw refuse("link_used");
      }
      users.setPasswordHash(row.user_id, hashed);
      revokeAll(row.user_id);
      const user = users.get(row.user_id);
      if (user !== null) {
        throttle.forget(signInKey(user.username));
      }
      return open(row.user_id, userAgent);
    },
    async changePassword(userId, current, next, keepToken) {
      const attempt = throttle.begin([
        {
          key: budgetKey(`change:${keepToken === null ? userId : tokenHash(keepToken)}`, null),
          free: CLIENT_TRIES,
          forgiveMs: CLIENT_FORGIVE_MS,
        },
      ]);
      const stored = users.passwordHash(userId);
      if (!(await verifyPassword(current, stored))) {
        throw refuse("wrong_password");
      }
      attempt.passed();
      checkPassword(next);
      const hashed = await hashPassword(next);
      if (!users.replacePasswordHash(userId, stored, hashed)) {
        throw refuse("password_changed");
      }
      if (keepToken === null) {
        revokeAll(userId);
      } else {
        dropOthers.run(userId, tokenHash(keepToken));
        deps.revoked(userId);
      }
      return newBrowser(userId, hashed);
    },
    revokeAll,
    dropLinks(userId) {
      dropLinks.run(userId);
    },
  };
}
