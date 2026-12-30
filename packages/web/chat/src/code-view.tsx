import type { FileRef } from "@apex-hub/core-transcript";
import { LOOK_BYTES, type MachineFileView, machineFilePath, type Workspace } from "@apex-hub/protocol";
import {
  focusGently,
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  Radio,
  RadioGroup,
  Tip,
  toastProblem,
  useLater,
  useNarrow,
  WaitIcon,
} from "@apex-hub/web-kit";
import { ArrowDown, ArrowUp, Code, Copy, Download, Eye, FileDiff, LoaderCircle, X } from "lucide-react";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { ChangeCount } from "./changed-lines";
import {
  colorsOf,
  type DiffColors,
  type PaintCode,
  paintInWorker,
  themeNow,
  watchTheme,
} from "./code-painter";
import type { Diff } from "./diff-blocks";
import { DiffPanes, measureOf, measureStyle, panesOf } from "./diff-panes";
import type { PickedFile } from "./diff-view";
import { FileIcon, fileIcon } from "./file-icons";
import { copyPath } from "./file-menu";
import { changeAt } from "./file-rows";
import { Content, hasTwoWays, isDrawing, type Way } from "./file-view";
import { fileSize } from "./files";
import { type LineMark, lineMarks, linesOfText, plainDiff } from "./line-marks";
import { useOverChat } from "./over-chat";
import { type LoadPdf, PdfView } from "./pdf-view";
import { countOf, StateLetter, splitPath } from "./repo-list";
import type { SidePort } from "./side-port";

export interface OpenedFile {
  readonly path: string;
  readonly line: number | null;
}

interface ShownFile {
  readonly path: string;
  readonly view: MachineFileView;
  readonly patch: string | null;
  readonly diff: Diff | null;
  readonly marks: readonly LineMark[];
  readonly colors: DiffColors | null;
}

const COLORS_WAIT_MS = 200;
const ALL_NEAR_LINES = 800;
const NONE_OPEN: ReadonlySet<number> = new Set();
const NOW_SIDE = ["now"] as const;
const NEW_FILE: ReadonlySet<string> = new Set(["added", "untracked"]);
const nothing = (): void => undefined;

const wholeOf = (cwd: string, path: string): string =>
  /^[~/]/.test(path) ? path : `${cwd.replace(/\/+$/, "")}/${path}`;

function saveFile(id: string, name: string): void {
  const link = document.createElement("a");
  link.href = machineFilePath(id);
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}

function straightened(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") {
      parts.pop();
    } else if (part !== ".") {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function insideOf({ path, view }: ShownFile, target: string): string {
  const top = view.path.endsWith(`/${path}`) ? view.path.slice(0, -path.length) : null;
  const whole = straightened(target);
  return top !== null && whole.startsWith(top) ? whole.slice(top.length) : whole;
}

const markStyle = ({ from, lines }: LineMark): CSSProperties & Record<"--from" | "--lines", number> => ({
  "--from": from - 1,
  "--lines": lines,
});

function MarkRuler({ marks, lines }: { readonly marks: readonly LineMark[]; readonly lines: number }) {
  const high: CSSProperties & Record<"--lines", number> = { "--lines": lines };
  return (
    <div className="dv-ruler" aria-hidden="true">
      <div style={high}>
        {marks.map(({ tone, from, lines: count }) => (
          <i
            key={`${tone}${from}`}
            data-tone={tone}
            style={{ top: `${((from - 1) / lines) * 100}%`, height: `${(count / lines) * 100}%` }}
          />
        ))}
      </div>
    </div>
  );
}

export function CodeView({
  i18n,
  port,
  cwd,
  tree,
  opened,
  asking,
  paint = paintInWorker,
  loadPdf,
  place,
  onDiff,
  onFile,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: SidePort;
  readonly cwd: string;
  readonly tree: Workspace | null;
  readonly opened: OpenedFile;
  readonly asking: boolean;
  readonly paint?: PaintCode;
  readonly loadPdf?: LoadPdf;
  readonly place?: Element | null;
  readonly onDiff: (picked: PickedFile) => void;
  readonly onFile: (file: OpenedFile) => void;
  readonly onClose: () => void;
}) {
  const { path, line } = opened;
  const home = useOverChat(place, onClose);
  const narrow = useNarrow();
  const body = useRef<HTMLElement>(null);
  const [shown, setShown] = useState<ShownFile | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [way, setWay] = useState<Way>("source");
  const [fetching, setFetching] = useState(false);
  const drawnNow = useRef(shown);
  drawnNow.current = shown;
  const change = useMemo(() => changeAt(tree, path), [tree, path]);
  const answered = shown?.path === path || failed === path;
  const slow = useLater(!answered);
  const latest = useRef(change);
  latest.current = change;
  useEffect(() => {
    const last = drawnNow.current;
    if (tree !== null && last?.path === path && last.view.kind !== "text") {
      return;
    }
    let wanted = true;
    const picked = latest.current;
    const patched =
      picked === null || NEW_FILE.has(picked.file.state)
        ? Promise.resolve(null)
        : port
            .patch({ repo: picked.repo, path: picked.file.path, from: picked.file.from, whole: false })
            .then(
              ({ patch, binary }) => (binary ? null : patch),
              () => null,
            );
    Promise.all([port.look(wholeOf(cwd, path)), patched]).then(
      async ([view, patch]) => {
        const before = drawnNow.current;
        const isNew = picked !== null && NEW_FILE.has(picked.file.state);
        const same =
          before?.path === path &&
          before.view.text === view.text &&
          before.view.kind === view.kind &&
          before.patch === (isNew ? "" : patch);
        if (!wanted || same) {
          setProblem(null);
          return;
        }
        const diff = view.kind === "text" ? plainDiff(linesOfText(view.text)) : null;
        const marks: readonly LineMark[] =
          diff === null
            ? []
            : isNew
              ? [{ tone: "added", from: 1, lines: diff.now.length }]
              : lineMarks(patch ?? "");
        const painting = diff === null ? null : colorsOf(paint, path, diff, themeNow());
        const soon = await Promise.race([
          painting,
          new Promise<null>((resolve) => setTimeout(resolve, COLORS_WAIT_MS, null)),
        ]);
        if (!wanted) {
          return;
        }
        const next = { path, view, patch: isNew ? "" : patch, diff, marks };
        if (before?.path !== path) {
          setWay(hasTwoWays(view) && picked === null && line === null ? "read" : "source");
        }
        setShown({ ...next, colors: soon });
        setProblem(null);
        setFailed(null);
        const colors = soon ?? (await painting);
        if (wanted && soon === null && colors !== null) {
          setShown((now) => (now?.view === view ? { ...now, colors } : now));
        }
      },
      (error: unknown) => {
        if (wanted) {
          setProblem(problemText(i18n, error));
          setFailed(path);
        }
      },
    );
    return () => {
      wanted = false;
    };
  }, [i18n, port, cwd, path, line, tree, paint]);
  const theme = useSyncExternalStore(watchTheme, themeNow);
  useEffect(() => {
    const last = drawnNow.current;
    if (last?.diff == null || last.colors === null || last.colors.theme === theme) {
      return;
    }
    let wanted = true;
    void colorsOf(paint, last.path, last.diff, theme).then((colors) => {
      if (wanted && colors !== null) {
        setShown((now) => (now?.view === last.view ? { ...now, colors } : now));
      }
    });
    return () => {
      wanted = false;
    };
  }, [paint, theme]);
  const drawn = slow ? null : shown;
  const seen = shown?.path;
  const showsLines = shown?.diff != null && way === "source";
  useLayoutEffect(() => {
    const box = body.current;
    if (box === null || seen === undefined || !showsLines) {
      return;
    }
    const high = Number.parseFloat(getComputedStyle(box).lineHeight) || 0;
    box.scrollTop = line === null ? 0 : Math.max(0, (line - 1) * high - box.clientHeight / 3);
    focusGently(box);
    for (const pane of box.querySelectorAll(".dv-scroll")) {
      pane.scrollLeft = 0;
    }
  }, [seen, line, showsLines]);
  const diff = drawn?.diff ?? null;
  const measures = useMemo(() => measureOf(diff), [diff]);
  const panes = useMemo(
    () => (diff === null ? [] : panesOf(i18n, diff.blocks, NONE_OPEN, NOW_SIDE, diff.digits, measures)),
    [i18n, diff, measures],
  );
  const follow = useCallback(
    (file: FileRef): void => {
      const last = drawnNow.current;
      onFile({ path: last === null ? file.path : insideOf(last, file.path), line: file.line });
    },
    [onFile],
  );
  const jump = (way: 1 | -1): void => {
    const box = body.current;
    if (box === null) {
      return;
    }
    const middle = box.scrollTop + box.clientHeight / 3;
    const tops = [...box.querySelectorAll<HTMLElement>(".cv-mark")].map(({ offsetTop }) => offsetTop);
    const next = way === 1 ? tops.find((top) => top > middle + 2) : tops.findLast((top) => top < middle - 2);
    if (next !== undefined) {
      box.scrollTop = next - box.clientHeight / 3;
    }
  };
  const download = (): void => {
    setFetching(true);
    port
      .offer(wholeOf(cwd, path))
      .then(({ id, name }) => saveFile(id, name))
      .catch((error: unknown) =>
        toastProblem(i18n.t("chat.files.notSaved", { name: splitPath(path)[1] }), problemText(i18n, error)),
      )
      .finally(() => setFetching(false));
  };
  if (shown === null && failed === null && !slow) {
    return null;
  }
  const view = drawn?.view ?? null;
  const headPath = failed === path ? path : (drawn?.path ?? path);
  const [folder, name] = splitPath(headPath);
  const marks = diff === null || way === "read" ? [] : (drawn?.marks ?? []);
  const wrong = failed === path;
  const head = headPath === path ? change : changeAt(tree, headPath);
  const letter = head?.file.state ?? null;
  const button = (label: string, icon: typeof X, onClick: () => void) => {
    const Icon = icon;
    return (
      <Tip label={label}>
        <button type="button" className="btn btn-ghost btn-icon" aria-label={label} onClick={onClick}>
          <Icon className="icon-sm" />
        </button>
      </Tip>
    );
  };
  return createPortal(
    <section className="diff-view" aria-label={name}>
      <header className="changes-head">
        <div>
          <h2>
            <FileIcon name={fileIcon(headPath)} />
            <b>{name}</b>
            {letter === null ? null : <StateLetter i18n={i18n} state={letter} />}
          </h2>
          <p>
            {folder === "" ? null : <code title={folder}>{folder}</code>}
            {head === null ? null : <ChangeCount changes={countOf([head.file])} />}
            {view === null || wrong ? null : <span>{fileSize(i18n, view.size)}</span>}
          </p>
        </div>
        <span role="status">
          {asking ? (
            <button type="button" className="btn btn-primary btn-xs" onClick={onClose}>
              {i18n.t("chat.diff.asking")}
            </button>
          ) : null}
        </span>
        {view === null || wrong || !hasTwoWays(view) ? null : narrow ? (
          way === "read" ? (
            button(i18n.t("chat.fileView.source"), Code, () => setWay("source"))
          ) : (
            button(i18n.t(`chat.fileView.${isDrawing(view) ? "drawing" : "read"}`), Eye, () => setWay("read"))
          )
        ) : (
          <RadioGroup
            className="seg"
            aria-label={i18n.t("chat.fileView.shown")}
            value={way}
            onValueChange={(value) => setWay(value === "read" ? "read" : "source")}
          >
            {(["read", "source"] as const).map((value) => (
              <Radio key={value} value={value} look="plain" className="seg-opt">
                {i18n.t(`chat.fileView.${value === "read" && isDrawing(view) ? "drawing" : value}`)}
              </Radio>
            ))}
          </RadioGroup>
        )}
        {marks.length === 0 || (letter !== null && NEW_FILE.has(letter)) ? null : (
          <>
            {button(i18n.t("chat.diff.up"), ArrowUp, () => jump(-1))}
            {button(i18n.t("chat.diff.down"), ArrowDown, () => jump(1))}
          </>
        )}
        {change === null ? null : button(i18n.t("chat.files.diff"), FileDiff, () => onDiff(change))}
        {view === null || wrong ? null : (
          <>
            {narrow ? null : button(i18n.t("chat.file.copy"), Copy, () => void copyPath(i18n, view.path))}
            <Tip label={i18n.t("chat.file.download")}>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label={i18n.t("chat.file.download")}
                aria-busy={fetching || undefined}
                onClick={download}
              >
                <WaitIcon busy={fetching} icon={Download} />
              </button>
            </Tip>
          </>
        )}
        {button(i18n.t("chat.worktree.close"), X, onClose)}
      </header>
      <ProblemNote problem={slow ? null : problem} />
      <div className="dv-frame" data-read={diff === null || way === "read" || undefined}>
        {slow ? (
          <p className="dv-none" role="status">
            <LoaderCircle className="icon-sm spin" />
          </p>
        ) : wrong || drawn === null || view === null ? null : view.kind === "pdf" ? (
          <PdfView
            key={view.id}
            i18n={i18n}
            name={view.name}
            src={machineFilePath(view.id)}
            onAgain={nothing}
            {...(loadPdf === undefined ? {} : { load: loadPdf })}
          />
        ) : diff === null || way === "read" ? (
          <Content
            key={view.id}
            i18n={i18n}
            opened={{ view, line: null, from: 0 }}
            way="read"
            onFile={follow}
            onAgain={nothing}
          />
        ) : (
          <>
            <section
              className="dv-body cv-body"
              ref={body}
              aria-label={name}
              style={measureStyle(measures, diff)}
              tabIndex={-1}
            >
              <DiffPanes
                panes={panes}
                far={diff.now.length > ALL_NEAR_LINES}
                colors={drawn.colors}
                onOpen={nothing}
              />
              {line === null ? null : (
                <i className="cv-hit" style={markStyle({ tone: "added", from: line, lines: 1 })} />
              )}
              {marks.map((mark, at) => (
                <button
                  key={`${mark.tone}${mark.from}`}
                  type="button"
                  className="cv-mark"
                  data-tone={mark.tone}
                  style={markStyle(mark)}
                  title={i18n.t(`chat.files.${mark.tone}`)}
                  aria-label={i18n.t(`chat.files.${mark.tone}`)}
                  onClick={() => (change === null ? undefined : onDiff({ ...change, change: at }))}
                />
              ))}
              {view.cut || diff.left > 0 ? (
                <p className="dv-none">
                  {i18n.t("chat.fileView.cut", { size: fileSize(i18n, Math.min(LOOK_BYTES, view.size)) })}
                </p>
              ) : null}
            </section>
            <MarkRuler marks={marks} lines={Math.max(1, diff.now.length)} />
          </>
        )}
      </div>
    </section>,
    home,
  );
}
