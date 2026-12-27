import type { HostCall, HostSocket } from "@apex-hub/server-kernel";
import { VISIT_COOKIE, withoutVisit } from "./viewers";

const CONNECT_MS = 10_000;
const HELD_MESSAGES = 1000;
const HOP: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const DROPPED_ASKED: ReadonlySet<string> = new Set([
  ...HOP,
  "cdn-loop",
  "content-length",
  "cookie",
  "expect",
  "forwarded",
  "host",
  "origin",
  "referer",
  "true-client-ip",
  "x-real-ip",
]);
const DROPPED_STARTS = ["x-forwarded-", "cf-", "sec-websocket-"];
const DROPPED_ANSWERED: ReadonlySet<string> = new Set([
  ...HOP,
  "alt-svc",
  "cache-control",
  "content-length",
  "date",
  "expires",
  "pragma",
  "referrer-policy",
  "server",
  "set-cookie",
  "strict-transport-security",
  "x-robots-tag",
]);
const BODILESS: ReadonlySet<number> = new Set([101, 204, 205, 304]);

export interface Way {
  readonly relay: number;
  readonly port: number;
  readonly origin: string;
  readonly originOf: (port: number) => string | null;
}

const localOrigin = (port: number): string => `http://127.0.0.1:${port}`;

export function askedHeaders(asked: Headers, { port, origin }: Way): Headers {
  const headers = new Headers();
  for (const [name, value] of asked) {
    if (!DROPPED_ASKED.has(name) && !DROPPED_STARTS.some((start) => name.startsWith(start))) {
      headers.append(name, value);
    }
  }
  headers.set("host", `127.0.0.1:${port}`);
  if (!headers.has("accept-encoding")) {
    headers.set("accept-encoding", "identity");
  }
  if (asked.has("origin")) {
    headers.set("origin", asked.get("origin") === origin ? localOrigin(port) : "null");
  }
  const referer = asked.get("referer");
  if (referer?.startsWith(`${origin}/`) === true) {
    headers.set("referer", `${localOrigin(port)}${referer.slice(origin.length)}`);
  }
  const cookies = withoutVisit(asked.get("cookie") ?? "");
  if (cookies !== "") {
    headers.set("cookie", cookies);
  }
  return headers;
}

const hostOnly = (cookie: string): string =>
  cookie
    .split(";")
    .filter((part, at) => at === 0 || part.split("=", 1)[0]?.trim().toLowerCase() !== "domain")
    .join(";");

export function movedTo(location: string, { originOf }: Pick<Way, "originOf">): string {
  const local = /^https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]):(\d+)(?=[/?#]|$)/i.exec(location);
  const origin = local === null ? null : originOf(Number(local[1]));
  return local === null || origin === null ? location : `${origin}${location.slice(local[0].length)}`;
}

export function answeredHeaders(answered: Headers, way: Way): Headers {
  const headers = new Headers();
  for (const [name, value] of answered) {
    if (!DROPPED_ANSWERED.has(name)) {
      headers.append(name, name === "location" ? movedTo(value, way) : value);
    }
  }
  for (const cookie of answered.getSetCookie()) {
    if (cookie.split("=", 1)[0]?.trim() !== VISIT_COOKIE) {
      headers.append("set-cookie", hostOnly(cookie));
    }
  }
  const kept = answered.get("cache-control")?.toLowerCase().includes("no-store") === true;
  headers.set("cache-control", kept ? "no-store" : "private, no-cache");
  headers.set("referrer-policy", "same-origin");
  headers.set("x-robots-tag", "noindex, nofollow");
  if (!headers.has("content-security-policy") && !headers.has("x-frame-options")) {
    headers.set("content-security-policy", "frame-ancestors 'self'");
  }
  return headers;
}

export async function passOn(request: Request, target: string, way: Way): Promise<Response> {
  const bare = request.method === "GET" || request.method === "HEAD";
  const answer = await fetch(`http://127.0.0.1:${way.relay}${target}`, {
    method: request.method,
    headers: askedHeaders(request.headers, way),
    redirect: "manual",
    decompress: false,
    timeout: false,
    signal: request.signal,
    ...(bare ? {} : { body: request.body, duplex: "half" }),
  });
  return new Response(BODILESS.has(answer.status) || request.method === "HEAD" ? null : answer.body, {
    status: answer.status,
    statusText: answer.statusText,
    headers: answeredHeaders(answer.headers, way),
  });
}

export function whenSent(answer: Response, done: () => void): Response {
  if (answer.body === null) {
    done();
    return answer;
  }
  const reader = answer.body.getReader();
  let over = false;
  const end = (): void => {
    if (!over) {
      over = true;
      done();
    }
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const part = await reader.read();
        if (part.done) {
          end();
          controller.close();
        } else {
          controller.enqueue(part.value);
        }
      } catch (error) {
        end();
        controller.error(error);
      }
    },
    cancel(reason) {
      end();
      return reader.cancel(reason);
    },
  });
  return new Response(body, answer);
}

const closeCode = (code: number): number => (code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000);

export async function passSocket(
  request: Request,
  target: string,
  way: Way,
  call: HostCall,
): Promise<boolean | null> {
  const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const headers = Object.fromEntries(askedHeaders(request.headers, way));
  const far: WebSocket = Reflect.construct(WebSocket, [
    `ws://127.0.0.1:${way.relay}${target}`,
    { headers, protocols },
  ]);
  far.binaryType = "arraybuffer";
  const held: (string | Uint8Array)[] = [];
  let near: Parameters<HostSocket["open"]>[0] | null = null;
  let gone: { readonly code: number; readonly reason: string } | null = null;
  const opened = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), CONNECT_MS);
    far.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(true);
    });
    far.addEventListener("message", ({ data }) => {
      const part = typeof data === "string" ? data : new Uint8Array(data);
      if (near !== null) {
        near.send(part);
      } else if (held.length < HELD_MESSAGES) {
        held.push(part);
      }
    });
    far.addEventListener("close", ({ code, reason }) => {
      clearTimeout(timer);
      gone = { code: closeCode(code), reason };
      near?.close(gone.code, reason);
      resolve(false);
    });
  });
  if (!opened) {
    far.close();
    return null;
  }
  const upgraded = call.upgrade(
    {
      open(link) {
        near = link;
        for (const part of held.splice(0)) {
          link.send(part);
        }
        if (gone !== null) {
          link.close(gone.code, gone.reason);
        }
      },
      message(data) {
        if (far.readyState === WebSocket.OPEN) {
          far.send(typeof data === "string" ? data : new Uint8Array(data));
        }
      },
      close(code, reason) {
        far.close(closeCode(code), reason);
      },
    },
    far.protocol === "" ? undefined : { "sec-websocket-protocol": far.protocol },
  );
  if (!upgraded) {
    far.close();
  }
  return upgraded;
}
