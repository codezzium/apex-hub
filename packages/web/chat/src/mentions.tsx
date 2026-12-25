import type { I18n } from "@apex-hub/web-kit";
import { FileText, Folder } from "lucide-react";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

export interface MentionPort {
  files(sessionId: string, query: string): Promise<readonly string[]>;
}

export interface Mention {
  readonly from: number;
  readonly to: number;
  readonly query: string;
  readonly quoted: boolean;
}

const PARTNERS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{", ">": "<" };
const WORD_END = /[\s"`”»]/;
const SENTENCE_SIGNS = /[,;:.!?'’]+$/;
const NEXT_QUOTE_OPENS = /^[\s@([{<]"\S/;
const PLAIN_PATH = /^[\w./-]+$/;
const OPEN_FOLDER = /(^|\s)@"([^"\n]*\/)(?=\s|$)(?![^"\n]*")/gm;

const OLD_LIST_MS = 1500;

const canStart = (text: string, at: number): boolean => at === 0 || /\s/.test(text.charAt(at - 1));

function wordEnd(text: string, start: number): number {
  const open: string[] = [];
  for (let at = start; at < text.length; at += 1) {
    const sign = text.charAt(at);
    const partner = PARTNERS[sign];
    if (WORD_END.test(sign) || (partner !== undefined && open.pop() !== partner)) {
      return at;
    }
    if ("([{<".includes(sign)) {
      open.push(sign);
    }
  }
  return text.length;
}

function quoteEnd(text: string, caret: number): number | null {
  const quote = text.indexOf('"', caret);
  return quote === -1 ||
    text.slice(caret, quote).includes("\n") ||
    NEXT_QUOTE_OPENS.test(text.slice(quote - 1, quote + 2))
    ? null
    : quote + 1;
}

export function mentionAt(text: string, caret: number): Mention | null {
  const before = text.slice(0, caret);
  const line = before.lastIndexOf("\n") + 1;
  let from = before.lastIndexOf("@");
  while (from > line && !canStart(text, from)) {
    from = before.lastIndexOf("@", from - 1);
  }
  if (from < line) {
    return null;
  }
  const upTo = (end: number): number => caret + text.slice(caret, end).replace(SENTENCE_SIGNS, "").length;
  if (before.charAt(from + 1) === '"') {
    const query = before.slice(from + 2);
    return query.includes('"')
      ? null
      : { from, to: quoteEnd(text, caret) ?? upTo(wordEnd(text, caret)), query, quoted: true };
  }
  const end = wordEnd(text, from + 1);
  return end < caret ? null : { from, to: upTo(end), query: before.slice(from + 1), quoted: false };
}

export function closeMentions(text: string): string {
  return text.replaceAll(OPEN_FOLDER, '$1@"$2"');
}

export function putMention(
  text: string,
  at: Pick<Mention, "from" | "to">,
  path: string,
): { readonly text: string; readonly caret: number } {
  const folder = path.endsWith("/");
  const plain = PLAIN_PATH.test(path) || path.includes('"');
  const word = plain ? `@${path}` : `@"${path}${folder ? "" : '"'}`;
  const behind = text.slice(at.to);
  const gap = folder || behind.startsWith(" ") ? "" : " ";
  return {
    text: `${text.slice(0, at.from)}${word}${gap}${behind}`,
    caret: at.from + word.length + (folder ? 0 : 1),
  };
}

export interface Mentioned {
  readonly paths: readonly string[] | null;
  readonly fresh: boolean;
}

interface MentionList {
  want(query: string | null): void;
  read(query: string | null): readonly string[] | null;
  knows(query: string | null): boolean;
  watch(listener: () => void): () => void;
}

async function filesFor(
  port: MentionPort,
  sessionId: string,
  query: string,
): Promise<readonly string[] | null> {
  try {
    const paths = await port.files(sessionId, query);
    return paths.filter((path) => path !== query || !path.endsWith("/"));
  } catch {
    return null;
  }
}

function createMentionList(port: MentionPort | undefined, sessionId: string): MentionList {
  const known = new Map<string, readonly string[]>();
  const listeners = new Set<() => void>();
  let wanted: string | null = null;
  let last: readonly string[] | null = null;
  let asking = false;
  let aging: ReturnType<typeof setTimeout> | undefined;
  const show = (paths: readonly string[] | null): void => {
    clearTimeout(aging);
    last = paths;
    for (const listener of [...listeners]) {
      listener();
    }
  };
  const ask = (query: string): void => {
    if (port === undefined || asking) {
      return;
    }
    asking = true;
    void filesFor(port, sessionId, query).then((paths) => {
      asking = false;
      if (wanted === null) {
        return;
      }
      if (paths !== null) {
        known.set(query, paths);
      }
      if (query === wanted) {
        show(paths);
      } else if (!known.has(wanted)) {
        ask(wanted);
      }
    });
  };
  return {
    want(query) {
      wanted = query;
      clearTimeout(aging);
      if (query === null) {
        known.clear();
        last = null;
        return;
      }
      const paths = known.get(query);
      if (paths === undefined) {
        aging = setTimeout(() => show(null), OLD_LIST_MS);
        ask(query);
      } else {
        last = paths;
      }
    },
    read: (query) => (query === null ? null : (known.get(query) ?? last)),
    knows: (query) => query !== null && known.has(query),
    watch: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useMentions(
  port: MentionPort | undefined,
  sessionId: string,
  query: string | null,
): Mentioned {
  const list = useMemo(() => createMentionList(port, sessionId), [port, sessionId]);
  useEffect(() => list.want(query), [list, query]);
  useEffect(() => () => list.want(null), [list]);
  const paths = useSyncExternalStore(list.watch, () => list.read(query));
  const fresh = useSyncExternalStore(list.watch, () => list.knows(query));
  return { paths, fresh };
}

export function MentionMenu({
  i18n,
  id,
  paths,
  active,
  onActive,
  onPick,
}: {
  readonly i18n: I18n;
  readonly id: string;
  readonly paths: readonly string[];
  readonly active: number;
  readonly onActive: (index: number) => void;
  readonly onPick: (path: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const current = paths[active];
  useEffect(() => {
    const box = list.current;
    const element = box?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (current === undefined || box == null || element == null) {
      return;
    }
    const top = element.offsetTop;
    const bottom = top + element.offsetHeight;
    if (top < box.scrollTop) {
      box.scrollTop = top;
    } else if (bottom > box.scrollTop + box.clientHeight) {
      box.scrollTop = bottom - box.clientHeight;
    }
  }, [active, current]);
  if (paths.length === 0) {
    return null;
  }
  return (
    <div
      ref={list}
      id={id}
      className="menu slash"
      role="listbox"
      aria-label={i18n.t("chat.files.at.label")}
      onMouseDown={(event) => event.preventDefault()}
    >
      {paths.map((path, index) => {
        const start = path.slice(0, -1).lastIndexOf("/") + 1;
        return (
          <div
            key={path}
            id={`${id}-${index}`}
            role="option"
            aria-label={path}
            aria-selected={index === active}
            data-index={index}
            data-highlighted={index === active ? "" : undefined}
            className="menu-item slash-item"
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onPick(path);
              }
            }}
            onMouseMove={() => {
              if (index !== active) {
                onActive(index);
              }
            }}
            onClick={() => onPick(path)}
          >
            {path.endsWith("/") ? <Folder className="icon-sm" /> : <FileText className="icon-sm" />}
            <span className="slash-name mention-name">{path.slice(start)}</span>
            {start === 0 ? null : (
              <span className="slash-desc mention-folder">
                <bdi dir="ltr">{path.slice(0, start)}</bdi>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
