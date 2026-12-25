import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useLater } from "./later";
import { ProblemNote } from "./problem-note";
import type { Problem } from "./problems";

const STRUT = "\u200b";

export function AnswerSlot({
  busy,
  problem,
  waiting,
  trouble = null,
  extra,
}: {
  readonly busy: boolean;
  readonly problem: Problem | null;
  readonly waiting?: string | undefined;
  readonly trouble?: string | null;
  readonly extra?: (problem: Problem) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [last, setLast] = useState(problem);
  if (problem !== last && (problem !== null || !busy)) {
    setLast(problem);
  }
  const long = useLater(busy);
  const held = busy || long;
  useLayoutEffect(() => {
    const slot = box.current;
    if (slot === null || !held) {
      return undefined;
    }
    slot.style.minHeight = `${slot.offsetHeight}px`;
    return () => {
      slot.style.minHeight = "";
    };
  }, [held]);
  const told = long ? null : last;
  return (
    <div className="answer-slot" ref={box}>
      <span className="answer-strut" aria-hidden="true">
        {STRUT}
      </span>
      {told !== null ? (
        <ProblemNote problem={told}>{extra?.(told)}</ProblemNote>
      ) : long && waiting !== undefined ? (
        <p className="answer-line" role="status">
          {waiting}
        </p>
      ) : null}
      {trouble === null || held ? null : (
        <p className="answer-line" data-tone="bad">
          {trouble}
        </p>
      )}
    </div>
  );
}
