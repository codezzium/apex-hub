const MOST = 200;
const NAME = "found";

export function wordsIn(row: HTMLElement, words: readonly string[]): Range[] {
  const ranges: Range[] = [];
  const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node !== null && ranges.length < MOST; node = texts.nextNode()) {
    const text = node.nodeValue ?? "";
    for (const word of words) {
      const at = word === "" ? -1 : text.indexOf(word);
      if (at !== -1) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + word.length);
        ranges.push(range);
      }
    }
  }
  return ranges;
}

export function markWords(ranges: readonly Range[]): void {
  if (typeof Highlight === "function" && "highlights" in CSS) {
    CSS.highlights.set(NAME, new Highlight(...ranges));
  }
}
