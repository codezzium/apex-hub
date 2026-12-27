import { createHighlighterCore, type HighlighterCore } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import type { CodeLanguage } from "./code-languages";

export type CodeTheme = "dark" | "light";

export interface CodeText {
  readonly text: string;
  readonly language: CodeLanguage;
  readonly theme: CodeTheme;
}

export interface CodePaint {
  readonly colors: readonly string[];
  readonly lines: readonly (readonly number[])[];
}

const LONGEST_LINE = 2000;
const PLAIN = -1;

const THEMES = {
  dark: { name: "vscode-dark", load: () => import("./vscode-dark.json") },
  light: { name: "vscode-light", load: () => import("./vscode-light.json") },
} as const;

const GRAMMARS = {
  bash: () => import("@shikijs/langs/bash"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  csharp: () => import("@shikijs/langs/csharp"),
  css: () => import("@shikijs/langs/css"),
  dart: () => import("@shikijs/langs/dart"),
  docker: () => import("@shikijs/langs/docker"),
  go: () => import("@shikijs/langs/go"),
  graphql: () => import("@shikijs/langs/graphql"),
  html: () => import("@shikijs/langs/html"),
  ini: () => import("@shikijs/langs/ini"),
  java: () => import("@shikijs/langs/java"),
  javascript: () => import("@shikijs/langs/javascript"),
  json: () => import("@shikijs/langs/json"),
  jsonc: () => import("@shikijs/langs/jsonc"),
  jsx: () => import("@shikijs/langs/jsx"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  lua: () => import("@shikijs/langs/lua"),
  makefile: () => import("@shikijs/langs/makefile"),
  markdown: () => import("@shikijs/langs/markdown"),
  php: () => import("@shikijs/langs/php"),
  powershell: () => import("@shikijs/langs/powershell"),
  python: () => import("@shikijs/langs/python"),
  ruby: () => import("@shikijs/langs/ruby"),
  rust: () => import("@shikijs/langs/rust"),
  scss: () => import("@shikijs/langs/scss"),
  sql: () => import("@shikijs/langs/sql"),
  swift: () => import("@shikijs/langs/swift"),
  toml: () => import("@shikijs/langs/toml"),
  tsx: () => import("@shikijs/langs/tsx"),
  typescript: () => import("@shikijs/langs/typescript"),
  vue: () => import("@shikijs/langs/vue"),
  xml: () => import("@shikijs/langs/xml"),
  yaml: () => import("@shikijs/langs/yaml"),
} as const satisfies Readonly<Record<CodeLanguage, unknown>>;

let made: Promise<HighlighterCore> | null = null;

async function painterFor(language: CodeLanguage, theme: CodeTheme): Promise<HighlighterCore> {
  made ??= createHighlighterCore({ engine: createJavaScriptRegexEngine({ forgiving: true }) });
  const painter = await made;
  const [grammar, colors] = await Promise.all([GRAMMARS[language](), THEMES[theme].load()]);
  await Promise.all([
    painter.loadLanguage(grammar.default),
    painter.loadTheme({ ...colors.default, type: theme }),
  ]);
  return painter;
}

export async function paintCode({ text, language, theme }: CodeText): Promise<CodePaint> {
  const painter = await painterFor(language, theme);
  const { name } = THEMES[theme];
  const plain = painter.getTheme(name).fg.toLowerCase();
  const colors: string[] = [];
  const places = new Map<string, number>([[plain, PLAIN]]);
  const placeOf = (color: string): number => {
    const known = places.get(color);
    if (known !== undefined) {
      return known;
    }
    places.set(color, colors.push(color) - 1);
    return colors.length - 1;
  };
  const rows = painter.codeToTokensBase(text, {
    lang: language,
    theme: name,
    tokenizeMaxLineLength: LONGEST_LINE,
  });
  const lines = rows.map((tokens) => {
    const line: number[] = [];
    for (const { content, color } of tokens) {
      const place = placeOf(color?.toLowerCase() ?? plain);
      const blank = content.trim() === "" && line.length > 0;
      if (blank || line.at(-1) === place) {
        line[line.length - 2] = (line.at(-2) ?? 0) + content.length;
      } else {
        line.push(content.length, place);
      }
    }
    return line.at(-1) === PLAIN ? line.slice(0, -2) : line;
  });
  return { colors, lines };
}
