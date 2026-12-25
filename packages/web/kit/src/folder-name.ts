export function folderName(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  const name = trimmed.split(/[\\/]/).at(-1) ?? "";
  return name === "" ? cwd : name;
}
