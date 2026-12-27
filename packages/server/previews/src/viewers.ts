import { randomBytes } from "node:crypto";

const TICKET_MS = 60 * 1000;
const VISIT_MS = 12 * 60 * 60 * 1000;
const TICKETS = 1000;
const VISITS = 5000;

export const VISIT_COOKIE = "__Host-apex_p";

interface Pass {
  readonly userId: string;
  readonly host: string;
  readonly until: number;
}

export interface Viewers {
  ticket(userId: string, host: string): string;
  enter(ticket: string, host: string): string | null;
  who(cookies: string | null, host: string): string | null;
  forget(userId: string): void;
}

const secret = (): string => randomBytes(32).toString("base64url");

export const visitCookie = (value: string): string =>
  `${VISIT_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${VISIT_MS / 1000}`;

export function withoutVisit(cookies: string): string {
  return cookies
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "" && part.split("=", 1)[0]?.trim() !== VISIT_COOKIE)
    .join("; ");
}

function visitOf(cookies: string | null): string | null {
  for (const part of (cookies ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === VISIT_COOKIE) {
      return part.slice(at + 1).trim();
    }
  }
  return null;
}

export function createViewers(now: () => number): Viewers {
  const tickets = new Map<string, Pass>();
  const visits = new Map<string, Pass>();

  const give = (passes: Map<string, Pass>, most: number, pass: Pass): string => {
    const at = now();
    for (const [key, known] of passes) {
      if (known.until <= at || passes.size >= most) {
        passes.delete(key);
      }
    }
    const key = secret();
    passes.set(key, pass);
    return key;
  };

  return {
    ticket: (userId, host) => give(tickets, TICKETS, { userId, host, until: now() + TICKET_MS }),
    enter(ticket, host) {
      const pass = tickets.get(ticket);
      tickets.delete(ticket);
      return pass === undefined || pass.host !== host || pass.until <= now()
        ? null
        : give(visits, VISITS, { userId: pass.userId, host, until: now() + VISIT_MS });
    },
    who(cookies, host) {
      const visit = visits.get(visitOf(cookies) ?? "");
      return visit === undefined || visit.host !== host || visit.until <= now() ? null : visit.userId;
    },
    forget(userId) {
      for (const passes of [tickets, visits]) {
        for (const [key, pass] of passes) {
          if (pass.userId === userId) {
            passes.delete(key);
          }
        }
      }
    },
  };
}
