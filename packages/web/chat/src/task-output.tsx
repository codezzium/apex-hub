import type { TaskOutput } from "@apex-hub/protocol";
import { type I18n, problemKey, problemLine, problemText } from "@apex-hub/web-kit";
import { Fragment, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

export interface TaskOutputPort {
  output(sessionId: string, taskId: string): Promise<TaskOutput>;
}

export interface TaskOutputProps {
  readonly i18n: I18n;
  readonly port: TaskOutputPort;
  readonly sessionId: string;
  readonly taskId: string;
  readonly running: boolean;
}

interface Shown {
  readonly text: string;
  readonly cut: boolean;
  readonly gone: number;
  readonly reading: boolean;
  readonly missed: TaskOutput | null;
}

interface Line {
  readonly at: number;
  readonly text: string;
}

interface Joined {
  readonly left: number;
  readonly text: string;
}

type Change = { readonly output: TaskOutput } | { readonly reading: boolean };

const PAUSE_MS = 2000;
const LONGEST_PAUSE_MS = 8000;
const LAST_TRIES = 3;
const MOST_KEPT = 50;
const LONGEST_READ = 100_000;
const SURE_OVERLAP = 100;
const NEAR_END = 8;
const NEVER = "claude_lacks_this";

const kept = new Map<string, TaskOutput>();
const asked = new Map<string, Promise<void>>();

const keyOf = (sessionId: string, taskId: string): string => `${sessionId} ${taskId}`;

function keep(key: string, output: TaskOutput): void {
  kept.delete(key);
  kept.set(key, output);
  for (const oldest of kept.keys()) {
    if (kept.size <= MOST_KEPT) {
      return;
    }
    kept.delete(oldest);
  }
}

const linesOf = ({ text, gone }: Shown): readonly Line[] =>
  (text.match(/[^\n]*\n|[^\n]+/g) ?? []).map((line, index) => ({ at: gone + index, text: line }));

function join(before: string, { text, cut }: TaskOutput): Joined | null {
  if (!cut) {
    return { left: 0, text };
  }
  const whole = before.slice(0, before.lastIndexOf("\n") + 1);
  const rest = text.slice(text.indexOf("\n") + 1);
  const start = `\n${rest.slice(0, rest.indexOf("\n") + 1)}`;
  let at = start === "\n" ? -1 : whole.indexOf(start);
  while (at !== -1 && !rest.startsWith(whole.slice(at + 1))) {
    at = whole.indexOf(start, at + 1);
  }
  if (at === -1 || whole.length - at < SURE_OVERLAP) {
    return null;
  }
  const front = whole.slice(0, at + 1);
  return { left: front.split("\n").length - 2, text: front + rest };
}

const fresh = ({ text, cut }: TaskOutput): Shown => ({ text, cut, gone: 0, reading: false, missed: null });

function follow(shown: Shown, newest: TaskOutput): Shown {
  return { ...fresh(newest), gone: shown.gone + (join(shown.text, newest)?.left ?? 0) };
}

function addBelow(shown: Shown, newest: TaskOutput): Shown {
  const joined = join(shown.text, newest);
  return joined === null || joined.text.length > LONGEST_READ
    ? { ...shown, missed: newest }
    : { ...shown, text: joined.text, missed: null };
}

function changed(shown: Shown | null, change: Change): Shown | null {
  if ("output" in change) {
    const { output } = change;
    if (shown === null) {
      return fresh(output);
    }
    return shown.reading ? addBelow(shown, output) : follow(shown, output);
  }
  if (shown === null || shown.reading === change.reading) {
    return shown;
  }
  return change.reading || shown.missed === null
    ? { ...shown, reading: change.reading }
    : follow(shown, shown.missed);
}

function Output({ i18n, port, sessionId, taskId, running }: TaskOutputProps) {
  const key = keyOf(sessionId, taskId);
  const [shown, change] = useReducer(changed, key, (known) => {
    const output = kept.get(known);
    return output === undefined ? null : fresh(output);
  });
  const [quiet, setQuiet] = useState<string | null>(null);
  const latest = useRef({ port, i18n });
  latest.current = { port, i18n };
  useEffect(() => {
    let over = false;
    let due = false;
    let tries = LAST_TRIES;
    let pause = PAUSE_MS;
    let seen: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (): Promise<"told" | "failed" | "never"> => {
      const words = latest.current.i18n;
      try {
        const output = await latest.current.port.output(sessionId, taskId);
        pause = output.text === seen ? Math.min(2 * pause, LONGEST_PAUSE_MS) : PAUSE_MS;
        seen = output.text;
        if (output.text.trim() === "") {
          setQuiet(words.t("chat.task.output.none"));
        } else {
          keep(key, output);
          change({ output });
        }
        return "told";
      } catch (error) {
        setQuiet(problemLine(problemText(words, error)));
        return problemKey(error) === NEVER ? "never" : "failed";
      }
    };
    const look = (): void => {
      if (due && document.visibilityState === "visible") {
        due = false;
        turn();
      }
    };
    const turn = (): void => {
      if (over) {
        return;
      }
      const open = asked.get(key);
      if (open !== undefined) {
        void open.then(turn);
        return;
      }
      const settled = ask().then((answer) => {
        asked.delete(key);
        tries -= 1;
        if (!over && answer !== "never" && (running || (answer === "failed" && tries > 0))) {
          timer = setTimeout(() => {
            due = true;
            look();
          }, pause);
        }
      });
      asked.set(key, settled);
    };
    turn();
    document.addEventListener("visibilitychange", look);
    return () => {
      over = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [key, sessionId, taskId, running]);
  const room = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLPreElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const text = shown?.text;
  const reading = shown?.reading;
  useLayoutEffect(() => {
    const pre = box.current;
    if (pre === null || text === undefined) {
      return;
    }
    if (reading === false) {
      pre.scrollTop = pre.scrollHeight;
    }
    if (pre.scrollHeight > pre.clientHeight || pre.scrollWidth > pre.clientWidth) {
      setScrolls(true);
    }
    if (room.current !== null) {
      room.current.style.minHeight = `${room.current.offsetHeight}px`;
    }
  }, [text, reading]);
  if (shown === null && !running) {
    return null;
  }
  return (
    <div ref={room} className="task-output" data-running={running || undefined}>
      {shown?.cut === true ? <p className="fold-note">{i18n.t("chat.task.output.cut")}</p> : null}
      <pre
        ref={box}
        className="code-block"
        role="log"
        aria-live="off"
        aria-label={i18n.t("chat.task.output.label")}
        tabIndex={scrolls ? 0 : undefined}
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) =>
          change({ reading: scrollHeight - scrollTop - clientHeight >= NEAR_END })
        }
      >
        {shown !== null ? (
          <code>
            {linesOf(shown).map((line) => (
              <Fragment key={line.at}>{line.text}</Fragment>
            ))}
          </code>
        ) : quiet === null ? null : (
          <span className="muted">{quiet}</span>
        )}
      </pre>
    </div>
  );
}

export function TaskOutputView(props: TaskOutputProps) {
  return <Output key={keyOf(props.sessionId, props.taskId)} {...props} />;
}
