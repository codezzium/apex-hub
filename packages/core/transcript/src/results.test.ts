import { expect, test } from "bun:test";
import { readableResult } from "./results";

test("a web search reads as a list of titles with their addresses, then what Claude read there", () => {
  const links = JSON.stringify([
    { title: "Release notes ", url: "https://docs.example.org/notes/" },
    { title: "Release notes", url: "https://docs.example.org/notes/" },
    { title: "", url: "https://example.org/b" },
    { title: "no address" },
  ]);
  const text = `Web search results for query: "what is [new]"\n\nLinks: ${links}\n\nTwo things are new.\n\n\nREMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.`;
  expect(readableResult("WebSearch", text)).toBe(
    "Release notes\nhttps://docs.example.org/notes/\n\nhttps://example.org/b\n\nTwo things are new.",
  );
  expect(readableResult("Bash", text)).toBe(text);
  for (const other of [
    "No results",
    'Web search results for query: "a"\n\nLinks: [broken]\n\nx',
    'Web search results for query: "a"\n\nNo links found.',
  ]) {
    expect(readableResult("WebSearch", other)).toBe(other);
  }
});

test("an output that Claude kept in a file loses only its tags", () => {
  const inner =
    "Output too large (29.5KB). Full output saved to: /home/dev/.claude/tool-results/a.txt\n\nPreview (first 2KB):\n$& one\n...";
  expect(readableResult("Bash", `<persisted-output>\n${inner}\n</persisted-output>`)).toBe(inner);
  expect(
    readableResult("Bash", `<persisted-output>\n${inner}\n</persisted-output>\nShell cwd was reset`),
  ).toBe(`${inner}\nShell cwd was reset`);
  expect(readableResult("Bash", "<persisted-output> is a tag")).toBe("<persisted-output> is a tag");
});
