import type { SessionSummary } from "@apex-hub/protocol";

export interface Crumb {
  readonly label: string;
  readonly path: string;
}

export function joinPath(base: string, name: string): string {
  return base === "/" ? `/${name}` : `${base.replace(/\/+$/, "")}/${name}`;
}

export function parentOf(path: string): string | null {
  const trimmed = path.replace(/\/+$/, "");
  if (trimmed === "") {
    return null;
  }
  const cut = trimmed.lastIndexOf("/");
  return cut <= 0 ? "/" : trimmed.slice(0, cut);
}

export function shown(path: string, home: string | null): string {
  if (home === null || home === "" || home === "/") {
    return path;
  }
  if (path === home) {
    return "~";
  }
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

export function crumbsOf(path: string, home: string | null): Crumb[] {
  const display = shown(path, home);
  if (display === "~" || display.startsWith("~/")) {
    const parts = display
      .split("/")
      .slice(1)
      .filter((part) => part !== "");
    const base = home ?? "~";
    return [
      { label: "~", path: base },
      ...parts.map((part, index) => ({
        label: part,
        path: joinPath(base, parts.slice(0, index + 1).join("/")),
      })),
    ];
  }
  const parts = path.split("/").filter((part) => part !== "");
  return [
    { label: "/", path: "/" },
    ...parts.map((part, index) => ({ label: part, path: `/${parts.slice(0, index + 1).join("/")}` })),
  ];
}

export function isPathInput(value: string): boolean {
  return value.startsWith("/") || value === "~" || value.startsWith("~/");
}

const fold = (text: string): string =>
  text.toLowerCase().replaceAll("\u0131", "i").replaceAll("i\u0307", "i");

export function filterFolders(folders: readonly string[], filter: string, hidden: boolean): string[] {
  const wanted = fold(filter.trim());
  const showHidden = hidden || wanted.startsWith(".");
  return folders.filter(
    (name) => (showHidden || !name.startsWith(".")) && (wanted === "" || fold(name).includes(wanted)),
  );
}

export function recentFolders(sessions: Iterable<SessionSummary>, grantId: string, limit = 5): string[] {
  const latest = new Map<string, number>();
  for (const session of sessions) {
    if (session.grantId !== grantId || session.cwd === "~") {
      continue;
    }
    const at = Math.max(session.updatedAt, session.state?.lastActivityAt ?? 0);
    latest.set(session.cwd, Math.max(latest.get(session.cwd) ?? 0, at));
  }
  return [...latest.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([cwd]) => cwd);
}
