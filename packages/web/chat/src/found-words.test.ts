import { describe, expect, test } from "bun:test";
import { wordsIn } from "./found-words";

const row = (html: string): HTMLElement => {
  const element = document.createElement("li");
  element.innerHTML = html;
  return element;
};
const texts = (html: string, ...words: string[]): string[] =>
  wordsIn(row(html), words).map(
    (range) => `${range.toString()} in ${range.startContainer.parentElement?.tagName}`,
  );

describe("the words of a hit in the message it opens", () => {
  test("are found in the drawn text, the first one first", () => {
    expect(
      texts(
        "<p>Bir <strong>mercimek</strong> çorbası</p><pre><code>mercimek()</code></pre>",
        "çorbası",
        "mercimek",
      ),
    ).toEqual(["mercimek in STRONG", "çorbası in P", "mercimek in CODE"]);
  });

  test("nothing is marked when the words are not there or none are known", () => {
    expect(texts("<p>Merhaba</p>", "selam")).toEqual([]);
    expect(texts("<p>Merhaba</p>", "")).toEqual([]);
    expect(texts("<p>Merhaba</p>")).toEqual([]);
  });

  test("a huge message marks no more than two hundred", () => {
    expect(wordsIn(row("<p>kelime</p>".repeat(500)), ["kelime"])).toHaveLength(200);
  });
});
