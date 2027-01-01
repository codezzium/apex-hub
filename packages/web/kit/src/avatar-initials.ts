export function avatarInitials(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "")
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toLocaleUpperCase() ?? "");
  const joined = letters.join("");
  return joined === "" ? "?" : joined;
}
