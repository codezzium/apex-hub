import { HubError, WireErrorSchema } from "@apex-hub/protocol";
import { pickLocale } from "@apex-hub/web-kit";
import { type ActiveWeb, activateWebModules, type WebModule } from "@apex-hub/web-shell";

export type FetchLike = (input: string) => Promise<Response>;

export async function loadActiveModules(fetchLike: FetchLike): Promise<string[]> {
  const response = await fetchLike("/api/modules");
  if (!response.ok) {
    const answer: unknown = await response.json().catch(() => null);
    const err = typeof answer === "object" && answer !== null ? Reflect.get(answer, "err") : null;
    throw new HubError(
      "internal",
      `the hub answered ${response.status} for its module list`,
      true,
      WireErrorSchema.safeParse(err).data?.detail ?? { problem: "hub_broken" },
    );
  }
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || !("modules" in body) || !Array.isArray(body.modules)) {
    throw new Error("the hub sent a module list in an unknown shape");
  }
  const modules: unknown[] = body.modules;
  if (!modules.every((id): id is string => typeof id === "string")) {
    throw new Error("the hub sent a module list in an unknown shape");
  }
  return modules;
}

export function bootWeb(
  available: readonly WebModule[],
  activeIds: readonly string[],
  languages: readonly string[],
): ActiveWeb {
  return activateWebModules(available, activeIds, pickLocale(languages));
}
