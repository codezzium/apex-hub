import { type HubError, refuse } from "@apex-hub/protocol";

const LOOPBACK = /^(localhost|([a-z0-9-]+\.)+localhost|127(\.\d{1,3}){3}|\[::1\])$/;

export type OriginProblem = "cross-origin" | "plain-http";

export function originProblem(request: Request): OriginProblem | null {
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return "cross-origin";
  }
  const origin = request.headers.get("origin");
  if (origin === null) {
    return null;
  }
  try {
    const { host, hostname, protocol } = new URL(origin);
    if (host !== (request.headers.get("host") ?? new URL(request.url).host)) {
      return "cross-origin";
    }
    return protocol === "https:" || (protocol === "http:" && LOOPBACK.test(hostname)) ? null : "plain-http";
  } catch {
    return "cross-origin";
  }
}

export function originRefusal(problem: OriginProblem): HubError {
  return refuse(problem === "plain-http" ? "plain_http" : "cross_origin");
}
