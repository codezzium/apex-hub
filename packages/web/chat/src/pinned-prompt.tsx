import type { Row } from "@apex-hub/core-transcript";
import type { I18n } from "@apex-hub/web-kit";
import { ArrowUp } from "lucide-react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

const LONGEST = 300;
const COVERED = 40;
const STEADY_MS = 350;
const CHANGE_MS = 200;

interface Prompt {
  readonly key: string;
  readonly text: string;
}

export function promptAbove(rows: readonly Row[], firstSeen: string | undefined): Prompt | null {
  let index = firstSeen === undefined ? -1 : rows.findIndex(({ key }) => key === firstSeen);
  if (rows[index]?.type === "user") {
    return null;
  }
  for (; index >= 0; index--) {
    const row = rows[index];
    if (
      row?.type === "user" &&
      row.state === undefined &&
      row.untaken !== true &&
      row.unsent !== true &&
      row.waiting !== true
    ) {
      const text = row.text === "" ? (row.files ?? []).map(({ name }) => name).join(", ") : row.text;
      return { key: row.key, text: text.slice(0, LONGEST).replace(/\s+/g, " ").trim() };
    }
  }
  return null;
}

function firstSeenIn(log: HTMLElement, list: HTMLElement): string | undefined {
  const top = log.getBoundingClientRect().top + COVERED;
  for (const child of list.children) {
    if (child instanceof HTMLElement && child.getBoundingClientRect().bottom > top) {
      return child.dataset.key;
    }
  }
  return undefined;
}

export function PinnedPrompt({
  i18n,
  sessionId,
  log,
  list,
  rows,
  onGo,
}: {
  readonly i18n: I18n;
  readonly sessionId: string;
  readonly log: RefObject<HTMLElement | null>;
  readonly list: RefObject<HTMLElement | null>;
  readonly rows: readonly Row[];
  readonly onGo: (key: string) => void;
}) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const latest = useRef(rows);
  latest.current = rows;
  const look = useCallback((): Prompt | null => {
    const next =
      log.current === null || list.current === null
        ? null
        : promptAbove(latest.current, firstSeenIn(log.current, list.current));
    setPrompt((last) => (last?.key === next?.key && last?.text === next?.text ? last : next));
    return next;
  }, [log, list]);
  const [said, setSaid] = useState<Prompt | null>(null);
  const about = useRef(sessionId);
  useEffect(() => {
    const next = look();
    if (about.current !== sessionId) {
      about.current = sessionId;
      setSaid((last) => (last?.text === next?.text ? next : null));
    }
  });
  useEffect(() => {
    const element = log.current;
    if (element === null) {
      return;
    }
    let frame = 0;
    const onScroll = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener("scroll", onScroll);
    };
  }, [log, look]);
  useEffect(() => {
    if (prompt === said) {
      return;
    }
    const timer = setTimeout(() => setSaid(prompt), said === null ? STEADY_MS : CHANGE_MS);
    return () => clearTimeout(timer);
  }, [prompt, said]);
  return said === null || said.text === "" ? null : (
    <div className="pin-place">
      <button
        type="button"
        className="pin"
        title={said.text}
        aria-label={i18n.t("chat.pin", { text: said.text })}
        onClick={() => onGo(said.key)}
      >
        <ArrowUp className="icon-sm" />
        <span>{said.text}</span>
      </button>
    </div>
  );
}
