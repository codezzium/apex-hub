export interface FileRef {
  readonly path: string;
  readonly line: number | null;
  readonly beside?: string;
}

const LONGEST = 1024;
const LINE = /(?::([1-9]\d{0,6})(?:[:-]\d{1,7})?|#L([1-9]\d{0,6})(?:-L?\d{1,7})?)$/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const PART = /^[\p{L}\p{N}\p{M}_.@+\-[\]()~%,=]+$/u;
const SPACED_PART = /^[\p{L}\p{N}\p{M}_.@+\-[\]()~%,='&–]+(?: [\p{L}\p{N}\p{M}_.@+\-[\]()~%,='&–]+)*$/u;
const FLAG = / --?[A-Za-z]/;
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const ENDING = /[^/]\.[\p{L}\p{N}]{1,8}$/u;
const HERE: ReadonlySet<string> = new Set(["", "~", ".", ".."]);

const words = (text: string): ReadonlySet<string> => new Set(text.split(" "));

const EXTENSIONS = words(
  "md mdx txt rst log csv tsv json jsonl yaml yml toml ini cfg conf env lock xml html htm css scss sass less " +
    "py pyi ipynb js mjs cjs ts tsx jsx vue svelte astro go rs java kt kts swift rb php c h cc cpp hpp cs " +
    "sh bash zsh fish ps1 bat cmd sql prisma graphql proto tf hcl lua dart ex exs erl hs ml r jl pl gd tscn " +
    "png jpg jpeg gif webp svg ico pdf zip gz tgz tar dump bak patch diff " +
    "xlsx xlsm xls docx doc pptx ppt odt ods odp rtf epub ndjson parquet sqlite sqlite3 " +
    "avif bmp tif tiff heic mp3 mp4 m4a wav ogg webm mov mkv flac ttf otf woff woff2 " +
    "m4v ogv avi 3gp aac opus oga m4b mka weba aif aiff " +
    "7z rar bz2 xz zst whl jar apk aab exe msi dmg iso deb rpm pem crt eml ics vcf bin dat img psd",
);
const DOTFILES = words(
  ".env .gitignore .gitattributes .dockerignore .editorconfig .prettierrc .eslintrc .npmrc .nvmrc " +
    ".python-version .bashrc .zshrc .profile .bash_profile .tmux.conf .vimrc",
);
const NAMES = words(
  "Dockerfile Makefile Procfile Caddyfile Justfile Gemfile Rakefile README LICENSE CHANGELOG",
);

export function unixPath(path: string): string {
  const [, drive, rest] = /^([A-Za-z]):[\\/](.*)$/s.exec(path) ?? [];
  return drive === undefined || rest === undefined
    ? path
    : `/${drive.toLowerCase()}/${rest.replaceAll("\\", "/")}`;
}

function splitLine(value: string): FileRef {
  const match = LINE.exec(value);
  return match === null || match.index === 0
    ? { path: value, line: null }
    : { path: value.slice(0, match.index), line: Number(match[1] ?? match[2]) };
}

function isFileName(name: string): boolean {
  if (NAMES.has(name) || DOTFILES.has(name) || name.startsWith(".env.")) {
    return true;
  }
  const dot = name.lastIndexOf(".");
  return dot > 0 && EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

export function fileRef(text: string): FileRef | null {
  const value = unixPath(text.trim());
  if (value === "" || value.length > LONGEST || value.endsWith("/") || value.includes("://")) {
    return null;
  }
  const ref = splitLine(value);
  const { path } = ref;
  const parts = path.split("/");
  const last = parts.at(-1) ?? "";
  if (/^(?:~|\.{1,2})?\//.test(path)) {
    const named = parts.filter((part) => !HERE.has(part));
    const whole =
      named.length > 0 &&
      named.every((part) => SPACED_PART.test(part)) &&
      (!path.includes(" ") || (!FLAG.test(path) && (isFileName(last) || ENDING.test(last))));
    return whole && (named.length > 1 || isFileName(last)) ? ref : null;
  }
  if (path.includes(" ")) {
    const [first = "", ...rest] = parts;
    const whole = PART.test(first) && rest.length > 0 && rest.every((part) => SPACED_PART.test(part));
    return whole && !FLAG.test(path) && isFileName(last) ? ref : null;
  }
  return parts.every((part) => PART.test(part)) && (parts.length > 2 || isFileName(last)) ? ref : null;
}

function decoded(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

export function linkRef(href: string): FileRef | null {
  const value = href.trim().replace(/^file:\/\/(?=\/)/i, "");
  if (value === "" || /^[#?]|^\/\//.test(value) || value.includes("://")) {
    return null;
  }
  const ref = splitLine(unixPath(decoded(value).replace(/^\/(?=[A-Za-z]:[\\/])/, "")));
  const { path } = ref;
  return SCHEME.test(path) || path.trim() === "" || path.length > LONGEST || UNSEEN.test(path) ? null : ref;
}

export const HUB_SERVER = "apex-hub";
export const SEND_FILES = "send_files";
const SENDERS: ReadonlySet<string> = new Set([`mcp__${HUB_SERVER}__${SEND_FILES}`, "SendUserFile"]);
export const MOST_SENT = 50;

export interface SentFiles {
  readonly files: readonly { readonly path: string; readonly name: string }[];
  readonly caption: string;
}

export const toolLabel = (name: string): string => (SENDERS.has(name) ? "Send" : name);

const FILE_FIELDS: ReadonlyMap<string, string> = new Map([
  ["Read", "file_path"],
  ["Write", "file_path"],
  ["Edit", "file_path"],
  ["MultiEdit", "file_path"],
  ["NotebookEdit", "notebook_path"],
]);

function shownPath(path: unknown): string | null {
  return typeof path === "string" && path !== "" && path.length <= LONGEST && !UNSEEN.test(path)
    ? unixPath(path)
    : null;
}

export function sentFiles(name: string, input: unknown): SentFiles | null {
  if (!SENDERS.has(name) || typeof input !== "object" || input === null) {
    return null;
  }
  const given: unknown = Reflect.get(input, "files");
  const caption: unknown = Reflect.get(input, "caption");
  const paths = (Array.isArray(given) ? given.slice(0, MOST_SENT) : [given])
    .map(shownPath)
    .filter((path) => path !== null);
  const files = [...new Set(paths)].map((path) => ({
    path,
    name: path.slice(path.lastIndexOf("/") + 1) || path,
  }));
  return files.length === 0 ? null : { files, caption: typeof caption === "string" ? caption.trim() : "" };
}

export function toolFile(name: string, input: unknown): string | null {
  const field = FILE_FIELDS.get(name);
  if (field === undefined) {
    const files = sentFiles(name, input)?.files ?? [];
    return files.length === 1 ? (files[0]?.path ?? null) : null;
  }
  return shownPath(typeof input !== "object" || input === null ? null : Reflect.get(input, field));
}
