export type AdminTab = "machines" | "people" | "claude" | "log";

export type AdminRoute =
  | { readonly page: AdminTab }
  | { readonly page: "machine" | "person" | "team"; readonly id: string };

export const ADMIN_TABS: readonly AdminTab[] = ["machines", "people", "claude", "log"];

const DETAILS = { machines: "machine", people: "person", teams: "team" } as const;
const FOLDERS = { machine: "machines", person: "people", team: "teams" } as const;
const ID = /^[A-Za-z0-9_.-]{1,64}$/;

export function parseAdminPath(path: string): AdminRoute {
  const [first = "", second, extra] = path.split("/").filter(Boolean);
  if (second === undefined) {
    const tab = ADMIN_TABS.find((entry) => entry === first);
    return { page: tab ?? (first === "teams" ? "people" : "machines") };
  }
  if (extra === undefined && ID.test(second) && Object.hasOwn(DETAILS, first)) {
    return { page: DETAILS[first as keyof typeof DETAILS], id: second };
  }
  return { page: "machines" };
}

export function adminPath(route: AdminRoute): string {
  if ("id" in route) {
    return `/${FOLDERS[route.page]}/${route.id}`;
  }
  return route.page === "machines" ? "" : `/${route.page}`;
}

export function adminHref(route: AdminRoute): string {
  return `#/admin${adminPath(route)}`;
}

export function tabOf(route: AdminRoute): AdminTab {
  if ("id" in route) {
    return route.page === "machine" ? "machines" : "people";
  }
  return route.page;
}
