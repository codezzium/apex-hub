import { HubError, WireErrorSchema } from "@apex-hub/protocol";

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export async function callJson(
  fetcher: Fetcher,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new HubError("delivery_failed", "the hub is not reachable", true, { problem: "hub_away" });
  }
  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  const reply = typeof parsed === "object" && parsed !== null ? parsed : null;
  if (response.ok && reply !== null && Reflect.get(reply, "ok") === true) {
    return Reflect.get(reply, "data");
  }
  const err = reply === null ? null : WireErrorSchema.safeParse(Reflect.get(reply, "err"));
  if (err?.success === true) {
    throw HubError.fromWire(err.data);
  }
  if (response.status === 401) {
    throw new HubError("unauthorized", "the hub answered 401");
  }
  throw new HubError("internal", `the hub answered ${response.status}`, false, {
    problem: "hub_broken",
    params: { status: response.status },
  });
}

export function opCaller(fetcher: Fetcher) {
  return (op: string, args: unknown, mutation = false): Promise<unknown> =>
    callJson(fetcher, "POST", `/api/op/${op}`, mutation ? { args, opId: crypto.randomUUID() } : { args });
}
