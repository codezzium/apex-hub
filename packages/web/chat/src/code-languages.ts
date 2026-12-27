const BY_ENDING = {
  bash: "bash sh zsh ksh",
  c: "c h",
  cpp: "cc cpp cxx hh hpp hxx",
  csharp: "cs csx",
  css: "css",
  dart: "dart",
  docker: "dockerfile",
  go: "go",
  graphql: "gql graphql",
  html: "htm html",
  ini: "cfg conf editorconfig env ini properties",
  java: "java",
  javascript: "cjs js mjs",
  json: "json webmanifest",
  jsonc: "jsonc",
  jsx: "jsx",
  kotlin: "kt kts",
  lua: "lua",
  makefile: "makefile mk",
  markdown: "markdown md mdx",
  php: "php",
  powershell: "ps1 psd1 psm1",
  python: "py pyi pyw",
  ruby: "gemspec rakefile rb",
  rust: "rs",
  scss: "scss",
  sql: "sql",
  swift: "swift",
  toml: "toml",
  tsx: "tsx",
  typescript: "cts mts ts",
  vue: "vue",
  xml: "csproj plist svg xaml xml",
  yaml: "yaml yml",
} as const;

export type CodeLanguage = keyof typeof BY_ENDING;

const NAMES: ReadonlySet<string> = new Set(["dockerfile", "env", "makefile", "rakefile"]);

const LANGUAGES: ReadonlyMap<string, string> = new Map(
  Object.entries(BY_ENDING).flatMap(([language, endings]) =>
    endings.split(" ").map((ending): [string, string] => [ending, language]),
  ),
);

const isLanguage = (name: string | undefined): name is CodeLanguage =>
  name !== undefined && Object.hasOwn(BY_ENDING, name);

export function languageOf(path: string): CodeLanguage | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const parts = name.split(".").filter((part) => part !== "");
  const ending = name.includes(".") ? parts.at(-1) : undefined;
  const whole = parts.find((part, at) => at === 0 && NAMES.has(part));
  const found = LANGUAGES.get(ending ?? "") ?? LANGUAGES.get(whole ?? "");
  return isLanguage(found) ? found : null;
}
