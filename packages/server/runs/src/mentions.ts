const MOST_PATHS = 50;
const LONGEST_PATH = 1024;
const LONGEST_QUERY = 200;
const CONTROL_SIGN = /\p{Cc}/u;
const UNSHOWABLE = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;

const isPath = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value.length <= LONGEST_PATH && !UNSHOWABLE.test(value);

export function fileMatchesOf(body: object): string[] {
  const raw: unknown = Reflect.get(body, "suggestions");
  const paths = new Set<string>();
  for (const entry of Array.isArray(raw) ? raw : []) {
    const path: unknown = typeof entry === "object" && entry !== null ? Reflect.get(entry, "path") : null;
    if (isPath(path)) {
      paths.add(path);
    }
    if (paths.size === MOST_PATHS) {
      break;
    }
  }
  const found = [...paths];
  return found.some((path) => path.includes("/")) ? found : found.map((path) => path.replaceAll("\\", "/"));
}

export function mentionQuery(text: string): string | null {
  return text.length > LONGEST_QUERY || CONTROL_SIGN.test(text) ? null : text.replace(/^\.\//, "");
}
