import { expect, test } from "bun:test";
import { withoutEscapes } from "./escapes";

test("colours, links, titles and cursor moves go, the text stays", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["plain [text] stays", "plain [text] stays"],
    ["\u001b[31mred\u001b[0m and \u001b[1;38;5;208mbold\u001b[m", "red and bold"],
    ["\u001b]0;window title\u0007done", "done"],
    ["\u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\", "link"],
    ["\u001b[2K\u001b[1Aline", "line"],
    ["\u001b(Bascii \u001b7save\u001b8", "ascii save"],
    ["cut off \u001b[3", "cut off "],
    ["cut off \u001b", "cut off "],
  ];
  expect(cases.map(([raw]) => withoutEscapes(raw))).toEqual(cases.map(([, shown]) => shown));
});
