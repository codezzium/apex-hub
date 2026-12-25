import { CircleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cls } from "./cls";
import { useLater } from "./later";
import type { Problem } from "./problems";

export type ProblemTone = "bad" | "warn";

export function ProblemNote({
  problem,
  trying = false,
  tone = "bad",
  className,
  children,
}: {
  readonly problem: Problem | null;
  readonly trying?: boolean;
  readonly tone?: ProblemTone;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  const [last, setLast] = useState(problem);
  if (problem !== last && (problem !== null || !trying)) {
    setLast(problem);
  }
  const long = useLater(trying);
  const shown = problem ?? (trying && !long ? last : null);
  if (shown === null) {
    return null;
  }
  return (
    <div className={cls("problem", className)} data-tone={tone} role="alert">
      <CircleAlert aria-hidden />
      <div className="problem-text">
        <p>{shown.why}</p>
        {shown.next === undefined ? null : <p className="problem-next">{shown.next}</p>}
        {children}
      </div>
    </div>
  );
}
