import { createHash } from "node:crypto";
import type { Transport } from "@apex-hub/machine-ssh";
import {
  localAddress,
  type PreviewDoor,
  type PreviewPage,
  type PreviewShare,
  type Previews,
  type PreviewTrial,
  refuse,
} from "@apex-hub/protocol";
import type { Grant } from "@apex-hub/server-fleet";
import type { HostAnswer, HostCall } from "@apex-hub/server-kernel";
import type { PreviewAddress } from "./address";
import { createGuests } from "./guests";
import { createLearned } from "./learned";
import { type NoticeKind, notice } from "./notices";
import { passOn, passSocket, type Way, whenSent } from "./proxy";
import { createRelays } from "./relay";
import {
  gateOf,
  learnedRules,
  type Pass,
  PatternError,
  type PatternRules,
  plainPath,
  type Scoped,
  shownPatterns,
} from "./rules";
import type { PreviewStore, Share } from "./store";
import { createViewers, visitCookie } from "./viewers";

const ENTER = "/__apex/enter";
const QUIET_SECONDS = 255;
const GUESTS = { atOnce: 32, waiting: 500, patienceMs: 20_000 };
const SHARES_EACH = 100;
const MISSING_SHOWN = 5;
const DAY_MS = 86_400_000;
const SAFE: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);
const GUEST: ReadonlySet<string> = new Set(["GET", "HEAD"]);

export interface PreviewDeps {
  readonly address: PreviewAddress;
  readonly store: PreviewStore;
  readonly now: () => number;
  readonly newId: () => string;
  readonly grant: (grantId: string) => Grant | null;
  readonly hostOf: (machineId: string) => string | null;
  readonly grantOfSession: (userId: string, sessionId: string) => string;
  readonly transport: (grantId: string) => Pick<Transport, "forward">;
}

export interface Spot {
  readonly sessionId: string;
  readonly link: string;
  readonly here: string;
}

export type ShareWish =
  | { readonly scope: "page"; readonly mark: string }
  | ({ readonly scope: "pattern" } & PatternRules)
  | { readonly scope: "site" };

export interface PreviewService {
  state(userId: string, sessionId: string, here: string): Previews;
  open(userId: string, link: string, asked: boolean, here: string): PreviewDoor;
  page(userId: string, spot: Spot): PreviewPage;
  trial(userId: string, spot: Spot, rules: PatternRules): PreviewTrial;
  share(userId: string, spot: Spot, wish: ShareWish, days: number | null): PreviewShare;
  close(userId: string, id: string): void;
  reaches(grantId: string): boolean;
  match(host: string): boolean;
  serve(request: Request, call: HostCall): Promise<HostAnswer>;
  forgetUser(userId: string): void;
  forgetSession(sessionId: string): void;
  forgetGrant(grantId: string): void;
  stop(): void;
}

interface Place {
  readonly grantId: string;
  readonly port: number;
  readonly path: string;
  readonly origin: string;
  readonly tail: string;
}

const placeKey = (grantId: string, port: number): string => `${grantId}:${port}`;
const hostOf = (origin: string): string => new URL(origin).host;

export function createPreviews(deps: PreviewDeps): PreviewService {
  const { address, store, now } = deps;
  const viewers = createViewers(now);
  const learned = createLearned(now);
  const relays = createRelays({ transport: deps.transport, now });
  const gates = new WeakMap<Scoped, (path: string) => Pass>();
  const shares = new Map<string, readonly Share[]>();
  const guests = createGuests(GUESTS);
  const reached = new Set<string>();

  const grantFor = (grantId: string): Grant | null => {
    const grant = deps.grant(grantId);
    return grant === null || grant.removedAt !== null ? null : grant;
  };
  const sharesAt = (grantId: string, port: number): readonly Share[] => {
    const key = placeKey(grantId, port);
    const known = shares.get(key) ?? store.at(grantId, port);
    shares.set(key, known);
    return known.filter(({ until }) => until === null || until > now());
  };
  const gate = (scoped: Scoped): ((path: string) => Pass) => {
    const known = gates.get(scoped) ?? gateOf(scoped);
    gates.set(scoped, known);
    return known;
  };
  const passFor = (open: readonly Share[], path: string): Pass => {
    let best: Pass = null;
    for (const { scoped } of open) {
      const pass = gate(scoped)(path);
      if (pass === "all") {
        return pass;
      }
      best = pass ?? best;
    }
    return best;
  };

  const place = (userId: string, { sessionId, link, here }: Spot): Place => {
    const grantId = deps.grantOfSession(userId, sessionId);
    const grant = grantFor(grantId);
    if (grant === null) {
      throw refuse("access_gone");
    }
    const local = localAddress(link);
    const door = local === null ? doorOf(link) : null;
    const port = local?.port ?? door?.port;
    if (port === undefined || (door !== null && door.grantId !== grantId)) {
      throw refuse("preview_no_link");
    }
    const origin = address.origin(store.labelOf(grantId, grant.machineName), port, here);
    if (origin === null) {
      throw refuse("previews_off");
    }
    const { pathname, search, hash } = new URL(link);
    const path = plainPath(pathname);
    if (path === null) {
      throw refuse("preview_no_link");
    }
    return { grantId, port, path, origin, tail: `${pathname}${search}${hash}` };
  };
  const doorOf = (link: string): { readonly grantId: string; readonly port: number } | null => {
    const read = URL.canParse(link) ? address.read(new URL(link).hostname) : null;
    const row = read === null ? null : store.byLabel(read.label);
    return read === null || row === null ? null : { grantId: row.grant_id, port: read.port };
  };

  const learnedOf = ({ grantId, port, path }: Place) => {
    const seen = learned.page(placeKey(grantId, port), path);
    const rules = seen === null ? [] : learnedRules(path, seen);
    const mark = createHash("sha256").update(JSON.stringify(rules)).digest("base64url").slice(0, 16);
    return { seen, rules, mark };
  };

  const shareView = (share: Share, here: string): PreviewShare | null => {
    const grant = grantFor(share.grantId);
    const origin =
      grant === null
        ? null
        : address.origin(store.labelOf(share.grantId, grant.machineName), share.port, here);
    return origin === null
      ? null
      : {
          id: share.id,
          link: `${origin}${share.path}`,
          port: share.port,
          path: share.path,
          scope: share.scoped.scope,
          patterns: [...shownPatterns(share.scoped)],
          until: share.until,
        };
  };

  const failed = (grantId: string, port: number, since: number, languages: string | null): Response => {
    const problem = relays.problem(grantId, port, since);
    const kind: NoticeKind = problem ?? "silent";
    return notice(kind, { status: 502, languages, port });
  };

  const wayTo = async (grantId: string, port: number, origin: string, label: string): Promise<Way> => {
    const { protocol, port: outer } = new URL(origin);
    const hub = `${protocol}//localhost${outer === "" ? "" : `:${outer}`}`;
    return {
      relay: await relays.port(grantId, port),
      port,
      origin,
      originOf: (other) => address.origin(label, other, hub),
    };
  };

  return {
    state(userId, sessionId, here) {
      const grantId = deps.grantOfSession(userId, sessionId);
      const grant = grantFor(grantId);
      if (grant === null) {
        return { address: null, hosts: [], shares: [] };
      }
      const origin = address.origin(store.labelOf(grantId, grant.machineName), "*", here);
      if (origin === null) {
        reached.delete(grantId);
      } else {
        reached.add(grantId);
      }
      return {
        address: origin,
        hosts: [deps.hostOf(grant.machineId), grant.machineName].filter((name) => name !== null),
        shares: store.of(sessionId).flatMap((share) => {
          const view = shareView(share, here);
          return view === null ? [] : [view];
        }),
      };
    },
    open(userId, link, asked, here) {
      const door = doorOf(link);
      const grant = door === null ? null : grantFor(door.grantId);
      if (door === null || grant === null || grant.userId !== userId) {
        throw refuse("preview_not_yours");
      }
      const { grantId, port } = door;
      const origin = address.origin(store.labelOf(grantId, grant.machineName), port, here);
      if (origin === null) {
        throw refuse("previews_off");
      }
      if (!asked && !store.opened(grantId, port)) {
        return { ask: { machine: grant.machineName, port } };
      }
      store.open(grantId, port);
      store.hubAt(grantId, here);
      const { pathname, search, hash } = new URL(link);
      const ticket = viewers.ticket(userId, hostOf(origin));
      const to = encodeURIComponent(`${pathname}${search}`);
      return { go: `${origin}${ENTER}?ticket=${ticket}&to=${to}${hash}` };
    },
    page(userId, spot) {
      const found = place(userId, spot);
      const { seen, rules, mark } = learnedOf(found);
      return { link: `${found.origin}${found.tail}`, opened: seen !== null, rules, mark };
    },
    trial(userId, spot, rules) {
      const found = place(userId, spot);
      const { seen } = learnedOf(found);
      const paths = [found.path, ...(seen?.keys() ?? [])];
      try {
        const pass = gateOf({ scope: "pattern", ...rules });
        const missing = paths.filter((path) => pass(path) === null);
        return {
          problem: null,
          page: pass(found.path) !== null,
          asked: paths.length,
          covered: paths.length - missing.length,
          missing: missing.slice(0, MISSING_SHOWN),
        };
      } catch (error) {
        if (error instanceof PatternError) {
          const problem = { pattern: error.pattern, text: error.message };
          return { problem, page: false, asked: paths.length, covered: 0, missing: [] };
        }
        throw error;
      }
    },
    share(userId, spot, wish, days) {
      const found = place(userId, spot);
      if (store.count(userId) >= SHARES_EACH) {
        throw refuse("previews_many", { count: SHARES_EACH });
      }
      let scoped: Scoped;
      if (wish.scope === "page") {
        const { seen, rules, mark } = learnedOf(found);
        if (seen === null) {
          throw refuse("preview_unopened");
        }
        if (mark !== wish.mark) {
          throw refuse("preview_changed");
        }
        scoped = { scope: "page", rules };
      } else if (wish.scope === "pattern") {
        scoped = { scope: "pattern", regex: wish.regex, patterns: wish.patterns };
        try {
          if (gateOf(scoped)(found.path) === null) {
            throw refuse("preview_misses_page");
          }
        } catch (error) {
          throw error instanceof PatternError
            ? refuse("preview_bad_pattern", { pattern: wish.patterns[error.pattern] ?? "" })
            : error;
        }
      } else {
        scoped = { scope: "site" };
      }
      const share: Share = {
        id: deps.newId(),
        userId,
        sessionId: spot.sessionId,
        grantId: found.grantId,
        port: found.port,
        path: found.tail,
        scoped,
        createdAt: now(),
        until: days === null ? null : now() + days * DAY_MS,
      };
      store.dropOld();
      store.add(share);
      shares.delete(placeKey(found.grantId, found.port));
      const view = shareView(share, spot.here);
      if (view === null) {
        throw refuse("previews_off");
      }
      return view;
    },
    close(userId, id) {
      const closed = store.close(userId, id);
      if (closed !== null) {
        shares.delete(placeKey(closed.grantId, closed.port));
      }
    },
    reaches: (grantId) => reached.has(grantId),
    match: (host) => address.read(host) !== null,
    async serve(request, call) {
      const url = new URL(request.url);
      const languages = request.headers.get("accept-language");
      const door = address.read(url.hostname);
      const row = door === null ? null : store.byLabel(door.label);
      const grant = row === null ? null : grantFor(row.grant_id);
      if (door === null || row === null || grant === null) {
        return notice("gone", { status: 404, languages });
      }
      const { port } = door;
      const grantId = grant.id;
      const host = url.host;
      const target = `${url.pathname}${url.search}`;
      if (url.pathname === ENTER) {
        const to = url.searchParams.get("to") ?? "";
        const visit =
          request.method === "GET" && /^\/(?![/\\])/.test(to)
            ? viewers.enter(url.searchParams.get("ticket") ?? "", host)
            : null;
        return visit === null
          ? notice("old", { status: 400, languages })
          : new Response(null, {
              status: 303,
              headers: {
                "cache-control": "no-store",
                location: to,
                "referrer-policy": "no-referrer",
                "set-cookie": visitCookie(visit),
              },
            });
      }
      const dest = request.headers.get("sec-fetch-dest");
      const site = request.headers.get("sec-fetch-site");
      const socket = request.headers.get("upgrade")?.toLowerCase() === "websocket";
      const from = request.headers.get("origin");
      const own = from !== null && URL.canParse(from) && new URL(from).host === host;
      const navigates = dest === "document";
      const near = site === null || site === "same-origin" || site === "none" || navigates;
      const owner = near && viewers.who(request.headers.get("cookie"), host) === grant.userId;
      const scheme = from !== null && own ? new URL(from).protocol : null;
      const origin =
        address.origin(door.label, port, `http://localhost${url.port === "" ? "" : `:${url.port}`}`) ??
        `${scheme ?? "http:"}//${host}`;
      const started = now();
      call.patience(QUIET_SECONDS);

      if (owner) {
        if ((socket || !SAFE.has(request.method)) && !own) {
          return notice("foreign", { status: 403, languages });
        }
        const way = await wayTo(grantId, port, origin, door.label);
        if (socket) {
          const upgraded = await passSocket(request, target, way, call);
          return upgraded === true ? undefined : failed(grantId, port, started, languages);
        }
        try {
          const answer = await passOn(request, target, way);
          const path = plainPath(url.pathname);
          const early = request.headers.get("sec-purpose")?.includes("prefetch") === true;
          if (request.method === "GET" && answer.status < 400 && path !== null && !early) {
            const referer = request.headers.get("referer") ?? "";
            const same = URL.canParse(referer) && new URL(referer).host === host;
            learned.note(placeKey(grantId, port), {
              path,
              dest: dest ?? "",
              referer: same ? plainPath(new URL(referer).pathname) : null,
            });
          }
          return answer;
        } catch {
          return failed(grantId, port, started, languages);
        }
      }

      const open = sharesAt(grantId, port);
      const path = plainPath(url.pathname);
      const pass = socket || !GUEST.has(request.method) || path === null ? null : passFor(open, path);
      if (pass === null) {
        const door =
          row.hub === null ? null : `${row.hub}/open.html#${encodeURIComponent(`${origin}${target}`)}`;
        if (open.length === 0 && door !== null && navigates && request.method === "GET") {
          return new Response(null, {
            status: 303,
            headers: { "cache-control": "no-store", location: door },
          });
        }
        return open.length === 0
          ? notice("first", { status: 401, languages })
          : notice("hidden", { status: 404, languages, owner: door });
      }
      const leave = await guests.enter(grantId);
      if (leave === null) {
        return notice("busy", { status: 503, languages });
      }
      try {
        const answer = await passOn(request, target, await wayTo(grantId, port, origin, door.label));
        const isPage = /^\s*(text\/html|application\/xhtml)/i.test(answer.headers.get("content-type") ?? "");
        if (pass === "no-pages" && isPage) {
          leave();
          void answer.body?.cancel();
          return notice("hidden", { status: 404, languages });
        }
        return whenSent(answer, leave);
      } catch {
        leave();
        return failed(grantId, port, started, languages);
      }
    },
    forgetUser: (userId) => viewers.forget(userId),
    forgetSession(sessionId) {
      store.dropSession(sessionId);
      shares.clear();
    },
    forgetGrant(grantId) {
      store.dropGrant(grantId);
      relays.drop(grantId);
      reached.delete(grantId);
      shares.clear();
    },
    stop: () => relays.stop(),
  };
}
