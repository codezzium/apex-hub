import type { Row } from "@apex-hub/core-transcript";
import type { I18n } from "@apex-hub/web-kit";
import { ArrowUp } from "lucide-react";
import { type RefObject, useCallback, useEffect, useReducer, useRef, useState } from "react";

const LONGEST = 2000;
const NAMED = 300;
const COVERED = 40;
const STEADY_MS = 350;
const CHANGE_MS = 200;
const ASK_AGAIN_MS = 3000;

interface Prompt {
  readonly key: string;
  readonly text: string;
  readonly seq?: number;
}

export interface PinnedPromptProps {
  readonly i18n: I18n;
  readonly sessionId: string;
  readonly log: RefObject<HTMLElement | null>;
  readonly list: RefObject<HTMLElement | null>;
  readonly rows: readonly Row[];
  readonly older: boolean;
  readonly onGo: (key: string) => void;
  readonly far?: FarPrompts;
}

export interface FarPrompts {
  readonly find: (sessionId: string, before: number) => Promise<{ seq: number; text: string } | null>;
  readonly go: (sessionId: string, seq: number) => void;
}

interface Asked {
  readonly sessionId: string;
  readonly before: number;
  readonly prompt?: Prompt | null;
}

const brief = (text: string): string => text.slice(0, LONGEST).replace(/\s+/g, " ").trim();

function answers({ before, prompt }: Asked, first: number): boolean {
  return first <= before && (prompt?.seq ?? 0) < first;
}

export function promptAbove(rows: readonly Row[], firstSeen: string | undefined): Prompt | null | undefined {
  let index = firstSeen === undefined ? -1 : rows.findIndex(({ key }) => key === firstSeen);
  if (index === -1 || rows[index]?.type === "user") {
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
      return { key: row.key, text: brief(text) };
    }
  }
  return undefined;
}

function firstSeenIn(log: HTMLElement, list: HTMLElement): string | undefined {
  const top = log.getBoundingClientRect().top + COVERED;
  for (const child of list.children) {
    if (
      child instanceof HTMLElement &&
      child.dataset.key !== undefined &&
      child.getBoundingClientRect().bottom > top
    ) {
      return child.dataset.key;
    }
  }
  return undefined;
}

export function PinnedPrompt({ i18n, sessionId, log, list, rows, older, onGo, far }: PinnedPromptProps) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const latest = useRef({ sessionId, rows, older, far });
  latest.current = { sessionId, rows, older, far };
  const asked = useRef<Asked | null>(null);
  const [, wake] = useReducer((count: number) => count + 1, 0);
  const farAbove = useCallback((): Prompt | null | undefined => {
    const { sessionId, rows, older, far } = latest.current;
    const first = rows[0]?.seq;
    if (!older || far === undefined || first === undefined) {
      return null;
    }
    const known = asked.current;
    if (known?.sessionId === sessionId && answers(known, first)) {
      return known.prompt;
    }
    const mine: Asked = { sessionId, before: first };
    asked.current = mine;
    far.find(sessionId, first).then(
      (found) => {
        if (asked.current === mine) {
          const prompt =
            found === null ? null : { key: `far ${found.seq}`, text: brief(found.text), seq: found.seq };
          asked.current = { ...mine, prompt };
          wake();
        }
      },
      () => {
        setTimeout(() => {
          asked.current = asked.current === mine ? null : asked.current;
        }, ASK_AGAIN_MS);
      },
    );
    return undefined;
  }, []);
  const shownIn = useRef(sessionId);
  const look = useCallback((): Prompt | null => {
    const near =
      log.current === null || list.current === null
        ? null
        : promptAbove(latest.current.rows, firstSeenIn(log.current, list.current));
    const next = near === undefined ? farAbove() : near;
    const moved = shownIn.current !== latest.current.sessionId;
    shownIn.current = latest.current.sessionId;
    if (next !== undefined || moved) {
      setPrompt((last) => (last?.key === next?.key && last?.text === next?.text ? last : (next ?? null)));
    }
    return next ?? null;
  }, [log, list, farAbove]);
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
        aria-label={i18n.t("chat.pin", { text: said.text.slice(0, NAMED) })}
        onClick={() => (said.seq === undefined ? onGo(said.key) : far?.go(sessionId, said.seq))}
        onWheel={(event) => log.current?.scrollBy({ top: event.deltaY })}
      >
        <ArrowUp className="icon-sm" />
        <span>{said.text}</span>
      </button>
    </div>
  );
}
