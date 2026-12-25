import { type FileRef, fileRef, linkRef } from "@apex-hub/core-transcript";
import DOMPurify from "dompurify";
import { Marked, type MarkedExtension, type Tokens } from "marked";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

const ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? char);
}

const SAFE_URL = /^(?:https?:\/\/|mailto:|#)/i;

export function isSafeUrl(href: string): boolean {
  return SAFE_URL.test(href.trim());
}

const WEB_ADDRESS = /^https?:\/\/[^\s<>"]+$/i;
const WITH_SUFFIX = /^((?:https?:\/\/|www\.)[^\s<]{0,2048}?)['’]\p{L}{1,8}(?=[\s.,;:!?)\]}"”*_]|$)/iu;

const fileMarks = ({ path, line }: FileRef): string =>
  ` role="button" tabindex="0" title="${escapeHtml(path)}" data-path="${escapeHtml(path)}"${line === null ? "" : ` data-line="${line}"`}`;

const outside = (href: string, body: string, title = ""): string =>
  `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"${title}>${body}</a>`;

let linked = false;

const RULES: MarkedExtension = {
  gfm: true,
  async: false,
  tokenizer: {
    url(src: string): Tokens.Link | false {
      const address = WITH_SUFFIX.exec(src)?.[1];
      return address === undefined
        ? false
        : {
            type: "link",
            raw: address,
            text: address,
            href: /^www\./i.test(address) ? `http://${address}` : address,
            tokens: [{ type: "text", raw: address, text: address }],
          };
    },
  },
  renderer: {
    html(token: Tokens.HTML | Tokens.Tag): string {
      return escapeHtml(token.text);
    },
    codespan(token: Tokens.Codespan): string {
      const body = escapeHtml(token.text);
      if (linked) {
        return `<code>${body}</code>`;
      }
      const address = token.text.trim();
      if (WEB_ADDRESS.test(address)) {
        return outside(address, `<code>${body}</code>`);
      }
      const file = fileRef(token.text);
      return file === null ? `<code>${body}</code>` : `<code${fileMarks(file)}>${body}</code>`;
    },
    link(token: Tokens.Link): string {
      const file = linkRef(token.href);
      const before = linked;
      linked = before || file !== null || isSafeUrl(token.href);
      const text = this.parser.parseInline(token.tokens);
      linked = before;
      if (file !== null) {
        return `<a${fileMarks(file)}>${text}</a>`;
      }
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : "";
      return isSafeUrl(token.href) ? outside(token.href.trim(), text, title) : text;
    },
    code(token: Tokens.Code): string {
      const lang = (token.lang ?? "").match(/^\S*/)?.[0] ?? "";
      const text = `${token.text.replace(/\n$/, "")}\n`;
      const kind = lang === "" ? "" : ` class="language-${escapeHtml(lang)}"`;
      return `<div class="code-wrap"><pre><code${kind}>${token.escaped ? text : escapeHtml(text)}</code></pre><button type="button" class="code-copy" data-copy-code></button></div>\n`;
    },
    image(token: Tokens.Image): string {
      const label = escapeHtml(token.text || token.href);
      const file = linkRef(token.href);
      if (file !== null) {
        return `<a${fileMarks(file)}>${label}</a>`;
      }
      return isSafeUrl(token.href) ? outside(token.href.trim(), label) : label;
    },
  },
};

const said = new Marked(RULES, { breaks: true });
const written = new Marked(RULES, { breaks: false });

const purify = DOMPurify.isSupported ? DOMPurify(window) : null;
purify?.setConfig({ USE_PROFILES: { html: true }, ADD_ATTR: ["target"] });

const cache = new Map<string, string>();
const CACHE_LIMIT = 500;

const clean = (html: string): string => (purify === null ? html : purify.sanitize(html));

export const renderDocument = (text: string): string => clean(written.parse(text, { async: false }));

export function renderMarkdown(text: string, cached = true): string {
  const hit = cache.get(text);
  if (hit !== undefined) {
    return hit;
  }
  const html = clean(said.parse(text, { async: false }));
  if (!cached) {
    return html;
  }
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  cache.set(text, html);
  return html;
}

export interface CopyLabels {
  readonly copy: string;
  readonly copied: string;
  readonly failed: string;
}

export const CopyLabelsContext = createContext<CopyLabels>({
  copy: "Copy code",
  copied: "Copied!",
  failed: "Could not copy",
});

const COPIED_MS = 1500;

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.append(field);
    field.select();
    const done = document.execCommand("copy");
    field.remove();
    return done;
  }
}

function label(button: Element, text: string): void {
  button.setAttribute("title", text);
  button.setAttribute("aria-label", text);
}

export const Markdown = memo(function Markdown({
  text,
  cached = true,
  document = false,
}: {
  readonly text: string;
  readonly cached?: boolean;
  readonly document?: boolean;
}) {
  const labels = useContext(CopyLabelsContext);
  const html = useMemo(
    () => (document ? renderDocument(text) : renderMarkdown(text, cached)),
    [text, cached, document],
  );
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = element.current;
    if (box === null) {
      return;
    }
    box.innerHTML = html;
    if (html.includes("code-copy")) {
      for (const button of box.querySelectorAll(".code-copy")) {
        label(button, labels.copy);
      }
    }
  }, [html, labels]);
  useEffect(() => {
    const box = element.current;
    if (box === null) {
      return;
    }
    const onClick = (event: Event): void => {
      const target = event.target;
      const button = target instanceof Element ? target.closest(".code-copy") : null;
      const code = button?.parentElement?.querySelector("pre");
      if (button == null || code == null) {
        return;
      }
      copyText((code.textContent ?? "").replace(/\n$/, "")).then((done) => {
        label(button, done ? labels.copied : labels.failed);
        button.toggleAttribute("data-copied", done);
        setTimeout(() => {
          label(button, labels.copy);
          button.removeAttribute("data-copied");
        }, COPIED_MS);
      });
    };
    box.addEventListener("click", onClick);
    return () => box.removeEventListener("click", onClick);
  }, [labels]);
  return <div className="typeset" ref={element} />;
});

const REVEAL_STEP_MS = 16;
const REVEAL_CATCH_UP_MS = 160;

export const DraftMarkdown = memo(function DraftMarkdown({ text }: { readonly text: string }) {
  const [shown, setShown] = useState(0);
  const last = useRef(0);
  useEffect(() => {
    if (shown >= text.length) {
      return;
    }
    let frame = 0;
    const step = (at: number): void => {
      const elapsed = at - last.current;
      if (elapsed < REVEAL_STEP_MS) {
        frame = requestAnimationFrame(step);
        return;
      }
      last.current = at;
      setShown((current) => {
        const left = text.length - current;
        const share = Math.min(1, elapsed / REVEAL_CATCH_UP_MS);
        return Math.min(text.length, current + Math.max(1, Math.ceil(left * share)));
      });
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [shown, text]);
  return <Markdown text={text.slice(0, Math.min(shown, text.length))} cached={false} />;
});
