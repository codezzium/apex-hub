import type { PreviewRule } from "@apex-hub/protocol";

const SPECIAL = /[.+?^${}()|[\]\\]/g;

const above = (path: string): string => {
  const cut = path.endsWith("/") ? path.slice(0, -1) : path;
  return cut.slice(0, cut.lastIndexOf("/") + 1);
};
const wide = (path: string): string => {
  const folder = above(path);
  return folder === "" || folder === "/" ? path : `${folder}*`;
};

export function firstPatterns(path: string, rules: readonly PreviewRule[]): readonly string[] {
  const found = rules.length === 0 ? [{ path, folder: false, part: "page" as const }] : rules;
  const patterns = found.map((rule) =>
    rule.part === "page" || rule.part === "frame"
      ? wide(rule.path)
      : rule.folder
        ? `${rule.path}*`
        : rule.path,
  );
  const covered = (pattern: string, by: string): boolean =>
    pattern !== by && by.endsWith("*") && pattern.startsWith(by.slice(0, -1));
  return [...new Set(patterns)]
    .filter((pattern) => !patterns.some((other) => covered(pattern, other)))
    .slice(0, 8);
}

export const asRegex = (pattern: string): string =>
  pattern.replace(SPECIAL, (sign) => `\\${sign}`).replaceAll("*", ".*");
