import { ANSWER_LIMITS, type QuestionAnswers } from "@apex-hub/protocol";

export interface QuestionOption {
  readonly label: string;
  readonly description: string;
}

export interface Question {
  readonly question: string;
  readonly header: string;
  readonly multiSelect: boolean;
  readonly options: readonly QuestionOption[];
}

export const QUESTION_LIMITS = {
  questions: ANSWER_LIMITS.entries,
  questionChars: ANSWER_LIMITS.questionChars,
  options: 50,
  headerChars: 200,
  labelChars: 5000,
  descriptionChars: 5000,
} as const;

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Reflect.get(value, name) : undefined;

const shown = (value: unknown, limit: number): string =>
  typeof value === "string" ? value.slice(0, limit) : "";

const exact = (value: unknown, limit: number): string | null =>
  typeof value === "string" && value.trim() !== "" && value.length <= limit ? value : null;

function optionsOf(value: unknown): QuestionOption[] {
  const found = new Map<string, QuestionOption>();
  for (const entry of Array.isArray(value) ? value : []) {
    const label = exact(fieldOf(entry, "label"), QUESTION_LIMITS.labelChars);
    if (label !== null && !found.has(label)) {
      found.set(label, {
        label,
        description: shown(fieldOf(entry, "description"), QUESTION_LIMITS.descriptionChars),
      });
    }
    if (found.size === QUESTION_LIMITS.options) {
      break;
    }
  }
  return [...found.values()];
}

export function questionsOf(input: unknown): readonly Question[] {
  const entries = fieldOf(input, "questions");
  const found = new Map<string, Question>();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const question = exact(fieldOf(entry, "question"), QUESTION_LIMITS.questionChars);
    if (question !== null && !found.has(question)) {
      found.set(question, {
        question,
        header: shown(fieldOf(entry, "header"), QUESTION_LIMITS.headerChars),
        multiSelect: fieldOf(entry, "multiSelect") === true,
        options: optionsOf(fieldOf(entry, "options")),
      });
    }
    if (found.size === QUESTION_LIMITS.questions) {
      break;
    }
  }
  return [...found.values()];
}

export function answersOf(value: unknown): QuestionAnswers | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const answers = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return answers.length === 0 ? null : Object.fromEntries(answers);
}
