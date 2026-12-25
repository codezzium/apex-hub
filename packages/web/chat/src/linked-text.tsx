import { Fragment } from "react";

const ADDRESS = /https?:\/\/[^\s<>"'’`]+/gi;
const LONGEST_ADDRESS = 8000;
const STOPS: ReadonlySet<string> = new Set(".,;:!?*_…");

const count = (text: string, sign: string): number => text.split(sign).length - 1;

function trimmed(address: string): string {
  let round = count(address, ")") - count(address, "(");
  let square = count(address, "]") - count(address, "[");
  let end = address.length;
  for (; end > 0; end--) {
    const sign = address[end - 1] ?? "";
    if (sign === ")" && round > 0) {
      round--;
    } else if (sign === "]" && square > 0) {
      square--;
    } else if (!STOPS.has(sign)) {
      break;
    }
  }
  return address.slice(0, end);
}

export function LinkedText({ text }: { readonly text: string }) {
  const parts: { readonly at: number; readonly text: string; readonly link: boolean }[] = [];
  let end = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const address = match[0].length > LONGEST_ADDRESS ? "" : trimmed(match[0]);
    if (URL.canParse(address)) {
      parts.push({ at: end, text: text.slice(end, match.index), link: false });
      parts.push({ at: match.index, text: address, link: true });
      end = match.index + address.length;
    }
  }
  if (parts.length === 0) {
    return text;
  }
  parts.push({ at: end, text: text.slice(end), link: false });
  return parts.map((part) =>
    part.link ? (
      <a key={part.at} href={part.text} target="_blank" rel="noopener noreferrer">
        {part.text}
      </a>
    ) : (
      <Fragment key={`${part.at}+`}>{part.text}</Fragment>
    ),
  );
}
