import { PREVIEW_PATH_CHARS, type PreviewPart, type PreviewRule } from "@apex-hub/protocol";
import { RE2JS } from "re2js";

const FRAMES: ReadonlySet<string> = new Set(["iframe", "frame", "embed", "object"]);
const ASSETS: ReadonlySet<string> = new Set([
  "audio",
  "font",
  "image",
  "manifest",
  "script",
  "sharedworker",
  "style",
  "track",
  "video",
  "worker",
]);
const SIBLINGS = 3;
const UNCLEAR = /[\\\0;%]|\/\/|(^|\/)\.\.?(\/|$)/;

export interface PatternRules {
  readonly regex: boolean;
  readonly patterns: readonly string[];
}

export type Scoped =
  | { readonly scope: "page"; readonly rules: readonly PreviewRule[] }
  | ({ readonly scope: "pattern" } & PatternRules)
  | { readonly scope: "site" };

export type Pass = "all" | "no-pages" | null;

export const partOf = (dest: string): PreviewPart =>
  FRAMES.has(dest) ? "frame" : ASSETS.has(dest) ? "asset" : "data";

export function plainPath(pathname: string): string | null {
  if (pathname.length > PREVIEW_PATH_CHARS) {
    return null;
  }
  try {
    const path = decodeURIComponent(pathname);
    return path.startsWith("/") && !UNCLEAR.test(path) ? path : null;
  } catch {
    return null;
  }
}

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
const above = (folder: string): string => folderOf(folder.slice(0, -1));

function gathered(folders: ReadonlySet<string>, mayOpen: (folder: string) => boolean): string[] {
  const under = new Map<string, number>();
  for (const folder of folders) {
    under.set(above(folder), (under.get(above(folder)) ?? 0) + 1);
  }
  const wide = [...under].flatMap(([folder, count]) =>
    count >= SIBLINGS && mayOpen(folder) ? [folder] : [],
  );
  const all = [...new Set([...folders, ...wide])].sort();
  return all.filter((folder) => !all.some((other) => other !== folder && folder.startsWith(other)));
}

export function learnedRules(page: string, seen: ReadonlyMap<string, string>): PreviewRule[] {
  const parts = [...seen].filter(([path]) => path !== page).sort(([a], [b]) => (a < b ? -1 : 1));
  const frames = parts.filter(([, dest]) => partOf(dest) === "frame").map(([path]) => path);
  const pages = [page, ...frames];
  const mayOpen = (folder: string): boolean =>
    folder !== "/" && !pages.some((path) => path.startsWith(folder));
  const rules: PreviewRule[] = [{ path: page, folder: false, part: "page" }];
  const open = (path: string): boolean =>
    rules.some((rule) => (rule.folder ? path.startsWith(rule.path) : path === rule.path));
  for (const path of frames) {
    const folder = folderOf(path);
    const own = folder !== "/" && !page.startsWith(folder);
    if (!open(own ? folder : path)) {
      rules.push({ path: own ? folder : path, folder: own, part: "frame" });
    }
  }
  const folders = new Set<string>();
  const single: string[] = [];
  for (const [path, dest] of parts) {
    if (partOf(dest) === "asset" && !open(path)) {
      const folder = folderOf(path);
      if (mayOpen(folder)) {
        folders.add(folder);
      } else {
        single.push(path);
      }
    }
  }
  for (const folder of gathered(folders, mayOpen)) {
    rules.push({ path: folder, folder: true, part: "asset" });
  }
  for (const path of single) {
    if (!open(path)) {
      rules.push({ path, folder: false, part: "asset" });
    }
  }
  for (const [path, dest] of parts) {
    if (partOf(dest) === "data" && !open(path)) {
      rules.push({ path, folder: false, part: "data" });
    }
  }
  return rules;
}

export class PatternError extends Error {
  readonly pattern: number;
  constructor(pattern: number, message: string) {
    super(message);
    this.name = "PatternError";
    this.pattern = pattern;
  }
}

function compiled({ regex, patterns }: PatternRules): RE2JS[] {
  return patterns.map((pattern, at) => {
    const source = regex
      ? pattern
      : pattern
          .split("*")
          .map((piece) => RE2JS.quote(piece))
          .join(".*");
    try {
      return RE2JS.compile(source);
    } catch (error) {
      throw new PatternError(at, error instanceof Error ? error.message : String(error));
    }
  });
}

export function gateOf(scoped: Scoped): (path: string) => Pass {
  if (scoped.scope === "site") {
    return () => "all";
  }
  if (scoped.scope === "pattern") {
    const wanted = compiled(scoped);
    return (path) => (wanted.some((pattern) => pattern.matches(path)) ? "all" : null);
  }
  return (path) => {
    let pass: Pass = null;
    for (const rule of scoped.rules) {
      if (rule.folder ? path.startsWith(rule.path) : path === rule.path) {
        if (!rule.folder || rule.part !== "asset") {
          return "all";
        }
        pass = "no-pages";
      }
    }
    return pass;
  };
}

export const shownPatterns = (scoped: Scoped): readonly string[] =>
  scoped.scope === "pattern"
    ? scoped.patterns
    : scoped.scope === "page"
      ? scoped.rules.map((rule) => (rule.folder ? `${rule.path}*` : rule.path))
      : ["/*"];
