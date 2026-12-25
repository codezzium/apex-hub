import type { Question } from "@apex-hub/core-transcript";
import { ANSWER_LIMITS } from "@apex-hub/protocol";

export interface QuestionPick {
  readonly labels: readonly string[];
  readonly own: boolean;
  readonly text: string;
}

export type QuestionPicks = ReadonlyMap<string, QuestionPick>;

export const NO_PICK: QuestionPick = { labels: [], own: false, text: "" };

export function answerTo(question: Question, pick: QuestionPick): string {
  const own = pick.own ? pick.text.trim() : "";
  if (!question.multiSelect) {
    return pick.own ? own : (pick.labels[0] ?? "");
  }
  const chosen = question.options
    .map((option) => option.label)
    .filter((label) => pick.labels.includes(label));
  return [...chosen, ...(own === "" ? [] : [own])].join(", ");
}

export function answersTo(
  questions: readonly Question[],
  picks: QuestionPicks,
): Readonly<Record<string, string>> | null {
  const answers = questions.map(
    (question) => [question.question, answerTo(question, picks.get(question.question) ?? NO_PICK)] as const,
  );
  return answers.some(([, answer]) => answer === "" || answer.length > ANSWER_LIMITS.chars)
    ? null
    : Object.fromEntries(answers);
}

export function isTooLong(questions: readonly Question[], picks: QuestionPicks): boolean {
  return questions.some(
    (question) => answerTo(question, picks.get(question.question) ?? NO_PICK).length > ANSWER_LIMITS.chars,
  );
}

const PLAN_LINES = 20;
const LINE_CHARS = 90;

export function isLongPlan(plan: string): boolean {
  let lines = 0;
  for (const line of plan.split("\n")) {
    lines += line.trim() === "" ? 0 : Math.ceil(line.length / LINE_CHARS);
  }
  return lines > PLAN_LINES;
}
