import { describe, expect, test } from "bun:test";
import { answersOf, QUESTION_LIMITS, questionsOf } from "./questions";

const colour = {
  question: "Which colour, exactly?",
  header: "Colour",
  options: [
    { label: "Red", description: "Red" },
    { label: "Blue", description: "Blue" },
  ],
  multiSelect: false,
};

describe("the questions of a request", () => {
  test("are read as Claude sent them", () => {
    const fruits = { ...colour, question: "Which fruits?", header: "Fruits", multiSelect: true };
    expect(questionsOf({ questions: [colour, fruits] })).toEqual([colour, fruits]);
  });

  test("lose what is broken or repeated, and nothing else", () => {
    const found = questionsOf({
      questions: [
        null,
        "text",
        { header: "no question" },
        { ...colour, question: "  " },
        { ...colour, question: "x".repeat(QUESTION_LIMITS.questionChars + 1) },
        { question: "Bare?" },
        {
          question: "Odd?",
          header: 7,
          multiSelect: "yes",
          options: [
            null,
            { label: "" },
            { label: 3 },
            { label: "A" },
            { label: "A", description: "again" },
            { label: "B", description: 1 },
          ],
        },
        { ...colour, question: "Bare?" },
      ],
    });
    expect(found).toEqual([
      { question: "Bare?", header: "", multiSelect: false, options: [] },
      {
        question: "Odd?",
        header: "",
        multiSelect: false,
        options: [
          { label: "A", description: "" },
          { label: "B", description: "" },
        ],
      },
    ]);
    for (const input of [null, 1, "x", [], {}, { questions: {} }, { questions: null }]) {
      expect(questionsOf(input)).toEqual([]);
    }
  });

  test("are limited in count and length", () => {
    const long = "y".repeat(5000);
    const found = questionsOf({
      questions: Array.from({ length: 50 }, (_, index) => ({
        question: `Question ${index}?`,
        header: long,
        options: Array.from({ length: 50 }, (__, at) => ({ label: `Option ${at}`, description: long })),
      })),
    });
    expect([found.length, found[0]?.options.length]).toEqual([
      QUESTION_LIMITS.questions,
      QUESTION_LIMITS.options,
    ]);
    expect([found[0]?.header.length, found[0]?.options[0]?.description.length]).toEqual([
      QUESTION_LIMITS.headerChars,
      QUESTION_LIMITS.descriptionChars,
    ]);
  });

  test("answers keep only texts, also for a question with an unusual name", () => {
    const answers = answersOf(JSON.parse('{"A?":"yes","B?":3,"__proto__":"odd"}'));
    expect(Object.entries(answers ?? {})).toEqual([
      ["A?", "yes"],
      ["__proto__", "odd"],
    ]);
    for (const value of [null, [], "x", {}, { a: 1 }]) {
      expect(answersOf(value)).toBeNull();
    }
  });
});
