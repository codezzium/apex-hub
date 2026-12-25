const KEPT_OUTPUT = /^<persisted-output>\r?\n([\s\S]*?)\r?\n?<\/persisted-output>/;
const SEARCH = /^Web search results for query: .*\n+Links: (\[.*\])\s*/;
const REMINDER = /\n+REMINDER: [^\n]*$/;

function linksOf(json: string): { readonly title: string; readonly url: string }[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) {
    return null;
  }
  const seen = new Set<string>();
  return raw.flatMap((entry: unknown) => {
    const title: unknown = typeof entry === "object" && entry !== null ? Reflect.get(entry, "title") : null;
    const url: unknown = typeof entry === "object" && entry !== null ? Reflect.get(entry, "url") : null;
    if (typeof url !== "string" || seen.has(url)) {
      return [];
    }
    seen.add(url);
    return [{ title: typeof title === "string" ? title.trim() : "", url }];
  });
}

export function readableResult(toolName: string, text: string): string {
  if (toolName === "WebSearch") {
    const found = SEARCH.exec(text);
    const links = found?.[1] === undefined ? null : linksOf(found[1]);
    if (found !== null && links !== null) {
      const list = links.map(({ title, url }) => (title === "" ? url : `${title}\n${url}`)).join("\n\n");
      const rest = text.slice(found[0].length).trimEnd().replace(REMINDER, "").trim();
      return [list, rest].filter((part) => part !== "").join("\n\n");
    }
  }
  return text.startsWith("<persisted-output>") ? text.replace(KEPT_OUTPUT, "$1") : text;
}
