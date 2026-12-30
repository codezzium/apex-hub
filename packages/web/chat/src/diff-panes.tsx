import type { I18n } from "@apex-hub/web-kit";
import { UnfoldVertical } from "lucide-react";
import {
  type CSSProperties,
  Fragment,
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CodePaint } from "./code-colors";
import type { DiffColors } from "./code-painter";
import type { ChangedLine, Diff, DiffBlock, SameLine, Span } from "./diff-blocks";

type Sign = "-" | "+";
type Tone = Sign | " ";

interface PaneLine {
  readonly numbers: string;
  readonly text: string;
  readonly at: number;
  readonly old: boolean;
  readonly mark: Span | null;
  readonly guides: number;
}

type Part =
  | { readonly kind: "lines"; readonly key: string; readonly tone: Tone; readonly lines: readonly PaneLine[] }
  | { readonly kind: "void"; readonly key: string; readonly count: number }
  | { readonly kind: "bar"; readonly key: string; readonly text: string; readonly at: number | null };

interface Section {
  readonly key: number;
  readonly changed: boolean;
  readonly parts: readonly Part[];
}

export interface Pane {
  readonly side: "old" | "now" | "both";
  readonly sections: readonly Section[];
}

const CHUNK_LINES = 50;
const NEAR_PX = 1200;
const LONGEST_INDENT = 8;
const GUIDES = 24;

export function indentOf(lines: readonly string[]): number {
  const counts = new Map<number, number>();
  let last = 0;
  for (const line of lines) {
    if (line.trim() !== "") {
      const lead = line.length - line.trimStart().length;
      const step = Math.abs(lead - last);
      if (line.startsWith("\t")) {
        return 4;
      }
      if (step > 1 && step <= LONGEST_INDENT) {
        counts.set(step, (counts.get(step) ?? 0) + 1);
      }
      last = lead;
    }
  }
  return [...counts].sort(([a, m], [b, n]) => n - m || a - b)[0]?.[0] ?? 4;
}

const WIDE_LETTERS = /[\u1100-\u115f\u2e80-\ud7ff\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60]/g;

export function widthOf(line: string, indent: number): number {
  const tabs = line.split("\t").length - 1;
  const wide = line.match(WIDE_LETTERS)?.length ?? 0;
  return line.length + tabs * (indent - 1) + wide;
}

export function guidesOf(lines: readonly string[], indent: number): readonly number[] {
  const levels = lines.map((line) => {
    if (line.trim() === "") {
      return null;
    }
    const lead = line.slice(0, line.length - line.trimStart().length).replaceAll("\t", " ".repeat(indent));
    return Math.min(GUIDES, Math.ceil(lead.length / indent));
  });
  const below: number[] = [];
  let next = 0;
  for (let at = levels.length - 1; at >= 0; at--) {
    next = levels[at] ?? next;
    below[at] = next;
  }
  let above = 0;
  return levels.map((level, at) => {
    above = level ?? above;
    return level ?? Math.min(above, below[at] ?? 0);
  });
}

export interface Measures {
  readonly indent: number;
  readonly longest: number;
  readonly old: readonly number[];
  readonly now: readonly number[];
}

export function measureOf(diff: Pick<Diff, "old" | "now"> | null): Measures {
  const { old = [], now = [] } = diff ?? {};
  const indent = indentOf(now.length > 0 ? now : old);
  const longest = [...old, ...now].reduce((most, line) => Math.max(most, widthOf(line, indent)), 0);
  return { indent, longest, old: guidesOf(old, indent), now: guidesOf(now, indent) };
}

export function measureStyle(
  { indent, longest }: Measures,
  diff: Pick<Diff, "digits"> | null,
): CSSProperties & Record<`--dv-${"indent" | "longest" | "digits"}`, number> {
  return { "--dv-indent": indent, "--dv-longest": longest, "--dv-digits": diff?.digits ?? 1 };
}

export function panesOf(
  i18n: I18n,
  blocks: readonly DiffBlock[],
  opened: ReadonlySet<number>,
  sides: readonly Pane["side"][],
  digits: number,
  guides: { readonly old: readonly number[]; readonly now: readonly number[] },
): readonly Pane[] {
  const number = (value: number | null): string => (value === null ? "" : String(value)).padStart(digits);
  const same = (line: SameLine, side: Pane["side"]): PaneLine => ({
    numbers:
      side === "both"
        ? `${number(line.before)} ${number(line.after)} `
        : `${number(side === "old" ? line.before : line.after)} `,
    text: line.text,
    at: line.at,
    old: false,
    mark: null,
    guides: guides.now[line.at] ?? 0,
  });
  const changed = (line: ChangedLine, sign: Sign, side: Pane["side"]): PaneLine => {
    const place = number(line.place);
    const none = number(null);
    const shown = side !== "both" ? place : sign === "-" ? `${place} ${none}` : `${none} ${place}`;
    return {
      numbers: `${shown}${sign === "-" ? "−" : "+"}`,
      text: line.text,
      at: line.at,
      old: sign === "-",
      mark: line.mark,
      guides: (sign === "-" ? guides.old : guides.now)[line.at] ?? 0,
    };
  };
  const partsOf = (block: DiffBlock, side: Pane["side"]): readonly Part[] => {
    if (block.kind === "gap") {
      return [{ kind: "bar", key: "gap", text: i18n.t("chat.diff.gap", { n: block.count }), at: null }];
    }
    if (block.kind === "fold" && !opened.has(block.at)) {
      const text = i18n.t("chat.diff.unfold", { n: block.lines.length });
      return [{ kind: "bar", key: "fold", text, at: block.at }];
    }
    if (block.kind !== "change") {
      return [{ kind: "lines", key: "same", tone: " ", lines: block.lines.map((line) => same(line, side)) }];
    }
    const parts: Part[] = [];
    const { gone, come } = block;
    if (side !== "now" && gone.length > 0) {
      parts.push({ kind: "lines", key: "-", tone: "-", lines: gone.map((line) => changed(line, "-", side)) });
    }
    if (side !== "old" && come.length > 0) {
      parts.push({ kind: "lines", key: "+", tone: "+", lines: come.map((line) => changed(line, "+", side)) });
    }
    const missing = side === "old" ? come.length - gone.length : gone.length - come.length;
    if (sides.length > 1 && missing > 0) {
      parts.push({ kind: "void", key: "void", count: missing });
    }
    return parts;
  };
  return sides.map((side) => ({
    side,
    sections: blocks.map((block) => ({
      key: block.at,
      changed: block.kind === "change",
      parts: partsOf(block, side),
    })),
  }));
}

function painted(text: string, line: number, paint: CodePaint | null, from = 0, to = text.length): ReactNode {
  const tokens = paint?.lines[line] ?? [];
  const parts: ReactNode[] = [];
  let start = 0;
  for (let index = 0; index < tokens.length && start < to; index += 2) {
    const end = start + (tokens[index] ?? 0);
    const part = text.slice(Math.max(start, from), Math.min(end, to));
    const color = paint?.colors[tokens[index + 1] ?? -1];
    if (part !== "" && end > from) {
      parts.push(
        color === undefined ? (
          part
        ) : (
          <span key={start} style={{ color }}>
            {part}
          </span>
        ),
      );
    }
    start = end;
  }
  return (
    <>
      {parts}
      {text.slice(Math.max(start, from), to)}
    </>
  );
}

function Line({
  line: { text, at, old, mark, guides },
  colors,
}: {
  readonly line: PaneLine;
  readonly colors: DiffColors | null;
}) {
  const paint = (old ? colors?.old : colors?.now) ?? null;
  const style: CSSProperties & Record<"--guides", number> = { "--guides": guides };
  return (
    <span className="dv-line" style={style}>
      {mark === null || mark[0] === mark[1] ? (
        painted(text, at, paint)
      ) : (
        <>
          {painted(text, at, paint, 0, mark[0])}
          <mark>{painted(text, at, paint, mark[0], mark[1])}</mark>
          {painted(text, at, paint, mark[1])}
        </>
      )}
      {"\n"}
    </span>
  );
}

const linesHigh = (count: number): CSSProperties & Record<"--lines", number> => ({ "--lines": count });

function Chunk({
  lines,
  far,
  colors,
}: {
  readonly lines: readonly PaneLine[];
  readonly far: boolean;
  readonly colors: DiffColors | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(!far);
  useEffect(() => {
    const element = box.current;
    if (!far || element === null) {
      setNear(true);
      return;
    }
    const watcher = new IntersectionObserver((entries) => setNear(entries.at(-1)?.isIntersecting === true), {
      root: element.closest(".dv-body"),
      rootMargin: `${NEAR_PX}px 0px`,
    });
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [far]);
  return (
    <div ref={box} className="dv-chunk" style={linesHigh(lines.length)}>
      {lines.map((line) => (
        <Line key={`${line.old ? "-" : "+"}${line.at}`} line={line} colors={near ? colors : null} />
      ))}
    </div>
  );
}

const TAGS = { " ": "div", "-": "del", "+": "ins" } as const;

const Numbers = memo(function Numbers({ sections }: { readonly sections: readonly Section[] }) {
  return (
    <div className="dv-gutter" aria-hidden="true">
      {sections.map(({ key, parts }) => (
        <Fragment key={key}>
          {parts.map((part) =>
            part.kind === "lines" ? (
              <pre key={part.key} data-tone={part.tone === " " ? undefined : part.tone}>
                {part.lines.map(({ numbers }) => numbers).join("\n")}
              </pre>
            ) : (
              <div
                key={part.key}
                className={part.kind === "bar" ? "dv-bar" : "dv-skip"}
                style={part.kind === "bar" ? undefined : linesHigh(part.count)}
              />
            ),
          )}
        </Fragment>
      ))}
    </div>
  );
});

const Code = memo(function Code({
  sections,
  far,
  colors,
  onOpen,
}: {
  readonly sections: readonly Section[];
  readonly far: boolean;
  readonly colors: DiffColors | null;
  readonly onOpen: (at: number) => void;
}) {
  const partOf = (part: Part): ReactNode => {
    if (part.kind === "void") {
      return <div key={part.key} className="dv-void" style={linesHigh(part.count)} />;
    }
    if (part.kind === "bar") {
      const { at, text } = part;
      return at === null ? (
        <div key={part.key} className="dv-bar">
          <span>{text}</span>
        </div>
      ) : (
        <button key={part.key} type="button" className="dv-bar" onClick={() => onOpen(at)}>
          <span>
            <UnfoldVertical className="icon-xs" aria-hidden />
            {text}
          </span>
        </button>
      );
    }
    const Lines = TAGS[part.tone];
    const chunks = Math.ceil(part.lines.length / CHUNK_LINES);
    return (
      <Lines key={part.key} className="dv-lines">
        {Array.from({ length: chunks }, (_, index) => index * CHUNK_LINES).map((start) => (
          <Chunk key={start} lines={part.lines.slice(start, start + CHUNK_LINES)} far={far} colors={colors} />
        ))}
      </Lines>
    );
  };
  return (
    <div className="dv-code">
      {sections.map(({ key, changed, parts }) =>
        changed ? (
          <div key={key} className="dv-change">
            {parts.map(partOf)}
          </div>
        ) : (
          <Fragment key={key}>{parts.map(partOf)}</Fragment>
        ),
      )}
    </div>
  );
});

function scrollTogether(box: HTMLElement): () => void {
  const together = ({ target }: Event): void => {
    if (target instanceof HTMLElement && target.matches(".dv-scroll, .dv-rail")) {
      for (const other of box.querySelectorAll<HTMLElement>(".dv-scroll, .dv-rail")) {
        if (other !== target && Math.abs(other.scrollLeft - target.scrollLeft) >= 1) {
          other.scrollLeft = target.scrollLeft;
        }
      }
    }
  };
  box.addEventListener("scroll", together, { capture: true, passive: true });
  return () => box.removeEventListener("scroll", together, { capture: true });
}

export function DiffPanes({
  panes,
  far,
  colors,
  onOpen,
}: {
  readonly panes: readonly Pane[];
  readonly far: boolean;
  readonly colors: DiffColors | null;
  readonly onOpen: (at: number) => void;
}) {
  const inside = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = inside.current?.parentElement;
    return box == null ? undefined : scrollTogether(box);
  }, []);
  return (
    <>
      <div className="dv-panes" ref={inside}>
        {panes.map(({ side, sections }) => (
          <div key={side} className="dv-pane" data-side={side}>
            <Numbers sections={sections} />
            <div className="dv-scroll">
              <Code sections={sections} far={far} colors={colors} onOpen={onOpen} />
            </div>
          </div>
        ))}
      </div>
      <div className="dv-rails" aria-hidden="true">
        {panes.map(({ side }) => (
          <div key={side} className="dv-rail" data-side={side}>
            <i />
          </div>
        ))}
      </div>
    </>
  );
}

export interface Stretch {
  readonly key: string;
  readonly tone: Sign;
  readonly from: number;
  readonly to: number;
}

const BAR_LINES = 1.5;

export function stretchesOf(panes: readonly Pane[]): {
  readonly lines: number;
  readonly stretches: readonly Stretch[];
} {
  const stretches: Stretch[] = [];
  let lines = 0;
  for (const { side, sections } of panes) {
    let line = 0;
    for (const { key, parts } of sections) {
      for (const part of parts) {
        const size =
          part.kind === "lines" ? part.lines.length : part.kind === "void" ? part.count : BAR_LINES;
        if (part.kind === "lines" && part.tone !== " ") {
          stretches.push({ key: `${side}${key}${part.tone}`, tone: part.tone, from: line, to: line + size });
        }
        line += size;
      }
    }
    lines = Math.max(lines, line);
  }
  return { lines, stretches };
}

export function DiffRuler({ panes }: { readonly panes: readonly Pane[] }) {
  const { lines, stretches } = useMemo(() => stretchesOf(panes), [panes]);
  return (
    <div className="dv-ruler" aria-hidden="true">
      <div style={linesHigh(lines)}>
        {stretches.map(({ key, tone, from, to }) => (
          <i
            key={key}
            data-tone={tone}
            style={{ top: `${(from / lines) * 100}%`, height: `${((to - from) / lines) * 100}%` }}
          />
        ))}
      </div>
    </div>
  );
}
