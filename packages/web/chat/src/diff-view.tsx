import type { ChangedFile, Workspace } from "@apex-hub/protocol";
import {
  focusGently,
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  Tip,
  useLater,
} from "@apex-hub/web-kit";
import { ArrowDown, ArrowUp, Columns2, LoaderCircle, Rows2, X } from "lucide-react";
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
import { type Diff, diffOf } from "./diff-blocks";
import { DiffPanes, DiffRuler, guidesOf, indentOf, type Pane, panesOf, widthOf } from "./diff-panes";
import { FileIcon, fileIcon } from "./file-icons";
import { shownPath } from "./patch-lines";
import { countOf, StateLetter, splitPath } from "./repo-list";
import { fileKey, type WorktreePort } from "./use-tree";

export interface PickedFile {
  readonly repo: string;
  readonly file: ChangedFile;
}

type Note = "same" | "binary" | "long" | null;

interface Shown extends PickedFile {
  readonly key: string;
  readonly patch: string;
  readonly diff: Diff | null;
  readonly note: Note;
  readonly problem: Problem | null;
  readonly colors: DiffColors | null;
}

const TWO_COLUMNS_FROM = 896;
const COLORS_WAIT_MS = 200;
const ALL_NEAR_LINES = 800;
const COLUMNS_KEY = "apex.diff.v1";
const BUSY_ELSEWHERE = '.dialog, [role="menu"]:not([data-closed]), [role="listbox"]:not([data-closed])';
const ONE_SIDED: ReadonlySet<string> = new Set(["added", "deleted", "untracked"]);

function keptColumns(): boolean {
  try {
    return localStorage.getItem(COLUMNS_KEY) !== "one";
  } catch {
    return true;
  }
}

function keepColumns(two: boolean): void {
  try {
    localStorage.setItem(COLUMNS_KEY, two ? "two" : "one");
  } catch {
    return;
  }
}

const placeOfView = (): Element =>
  document.querySelector("[data-active] > .pane-body") ??
  document.querySelector(".workspace-main") ??
  document.body;

function useWide(element: Element): boolean {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const measure = (): void => setWide(element.clientWidth >= TWO_COLUMNS_FROM);
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [element]);
  return wide;
}

const NONE_OPEN: ReadonlySet<number> = new Set();
const NO_PANES: readonly Pane[] = [];
const TWO_SIDES = ["old", "now"] as const;
const OLD_SIDE = ["old"] as const;
const NEW_SIDE = ["now"] as const;
const MIXED = ["both"] as const;

export function DiffView({
  i18n,
  port,
  tree,
  picked,
  gone,
  asking,
  paint = paintInWorker,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: WorktreePort;
  readonly tree: Workspace | null;
  readonly picked: PickedFile;
  readonly gone: boolean;
  readonly asking: boolean;
  readonly paint?: PaintCode;
  readonly onClose: () => void;
}) {
  const { repo, file } = picked;
  const { path, from } = file;
  const key = fileKey(repo, path);
  const [shown, setShown] = useState<Shown | null>(null);
  const [opened, setOpened] = useState(NONE_OPEN);
  const [asksTwo, setAsksTwo] = useState(keptColumns);
  const body = useRef<HTMLElement>(null);
  const latest = useRef(picked);
  latest.current = picked;
  const drawnNow = useRef(shown);
  drawnNow.current = shown;
  const [home] = useState(placeOfView);
  const wide = useWide(home);
  const old = shown !== null && shown.key !== key;
  const slow = useLater(shown === null || old);
  useEffect(() => {
    let wanted = tree !== null;
    if (!wanted) {
      return;
    }
    const show = (patch: string, diff: Diff | null, note: Note, colors: DiffColors | null): void =>
      setShown((last) =>
        last?.key === key && note === "same" && last.diff !== null
          ? { ...last, problem: null }
          : { ...latest.current, key, patch, diff, note, colors, problem: null },
      );
    port.patch({ repo, path, from, whole: true }).then(
      async ({ patch, cut, binary }) => {
        const last = drawnNow.current;
        if (!wanted || (last?.key === key && last.patch === patch && last.problem === null)) {
          return;
        }
        const diff = binary ? null : diffOf(patch);
        const long = cut || (diff?.left ?? 0) > 0;
        const note = binary ? "binary" : long ? "long" : diff === null ? "same" : null;
        const painting = diff === null ? null : colorsOf(paint, path, diff, themeNow());
        const soon = await Promise.race([
          painting,
          new Promise<null>((resolve) => setTimeout(resolve, COLORS_WAIT_MS, null)),
        ]);
        if (wanted) {
          show(patch, diff, note, soon);
        }
        const colors = soon ?? (await painting);
        if (wanted && soon === null && colors !== null) {
          setShown((now) => (now?.key === key && now.patch === patch ? { ...now, colors } : now));
        }
      },
      (error: unknown) => {
        if (wanted) {
          const problem = problemText(i18n, error);
          setShown((last) =>
            last?.key === key
              ? { ...last, problem }
              : { ...latest.current, key, patch: "", diff: null, note: null, colors: null, problem },
          );
        }
      },
    );
    return () => {
      wanted = false;
    };
  }, [i18n, port, tree, key, repo, path, from, paint]);
  const theme = useSyncExternalStore(watchTheme, themeNow);
  useEffect(() => {
    const last = drawnNow.current;
    if (last?.diff == null || last.colors === null || last.colors.theme === theme) {
      return;
    }
    let wanted = true;
    void colorsOf(paint, last.file.path, last.diff, theme).then((colors) => {
      if (wanted && colors !== null) {
        setShown((now) => (now?.patch === last.patch && now.key === last.key ? { ...now, colors } : now));
      }
    });
    return () => {
      wanted = false;
    };
  }, [paint, theme]);
  useEffect(() => {
    const chat = home.querySelector<HTMLElement>(":scope > .chat");
    chat?.toggleAttribute("inert", true);
    return () => {
      chat?.toggleAttribute("inert", false);
    };
  }, [home]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const typing = event.target instanceof Element && event.target.matches("input, textarea");
      if (event.key === "Escape" && !typing && document.querySelector(BUSY_ELSEWHERE) === null) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  const seen = shown?.key;
  useLayoutEffect(() => {
    const box = body.current;
    setOpened(NONE_OPEN);
    if (box !== null && seen !== undefined) {
      const first = box.querySelector<HTMLElement>(".dv-change");
      box.scrollTop = first === null ? 0 : first.offsetTop - box.clientHeight / 3;
      focusGently(box);
      for (const pane of box.querySelectorAll(".dv-scroll")) {
        pane.scrollLeft = 0;
      }
    }
  }, [seen]);
  const two = wide && asksTwo && shown !== null && !ONE_SIDED.has(shown.file.state);
  const place = useRef(0);
  useLayoutEffect(() => {
    const box = body.current;
    if (box !== null && place.current > 0 && typeof two === "boolean") {
      box.scrollTop = place.current * box.scrollHeight;
      place.current = 0;
    }
  }, [two]);
  const guides = useMemo(() => {
    const { old = [], now = [] } = shown?.diff ?? {};
    const indent = indentOf(now.length > 0 ? now : old);
    const longest = [...old, ...now].reduce((most, line) => Math.max(most, widthOf(line, indent)), 0);
    return { indent, longest, old: guidesOf(old, indent), now: guidesOf(now, indent) };
  }, [shown?.diff]);
  const state = shown?.file.state;
  const panes = useMemo(() => {
    const sides = two
      ? TWO_SIDES
      : state === "deleted"
        ? OLD_SIDE
        : ONE_SIDED.has(state ?? "")
          ? NEW_SIDE
          : MIXED;
    return shown?.diff == null
      ? NO_PANES
      : panesOf(i18n, shown.diff.blocks, opened, sides, shown.diff.digits, guides);
  }, [i18n, shown?.diff, state, two, opened, guides]);
  const onOpen = useCallback((at: number) => setOpened((last) => new Set([...last, at])), []);
  const jump = (way: 1 | -1): void => {
    const box = body.current;
    if (box === null) {
      return;
    }
    const line = box.scrollTop + box.clientHeight / 3;
    const tops = [...box.querySelectorAll<HTMLElement>(".dv-change")].map(({ offsetTop }) => offsetTop);
    const next = way === 1 ? tops.find((top) => top > line + 2) : tops.findLast((top) => top < line - 2);
    if (next !== undefined) {
      box.scrollTop = next - box.clientHeight / 3;
    }
  };
  const changeColumns = (): void => {
    const box = body.current;
    place.current = box === null ? 0 : box.scrollTop / box.scrollHeight;
    keepColumns(!asksTwo);
    setAsksTwo(!asksTwo);
  };
  if (shown === null && !slow) {
    return null;
  }
  const drawn = slow ? null : shown;
  const head = drawn ?? picked;
  const [folder, name] = splitPath(head.file.path);
  const where = [head.repo === "" ? "" : shownPath(head.repo), folder]
    .filter((part) => part !== "")
    .join("/");
  const diff = drawn?.diff ?? null;
  const measures: CSSProperties & Record<`--dv-${"indent" | "longest" | "digits"}`, number> = {
    "--dv-indent": guides.indent,
    "--dv-longest": guides.longest,
    "--dv-digits": diff?.digits ?? 1,
  };
  const far = diff !== null && diff.now.length + diff.removed > ALL_NEAR_LINES;
  return createPortal(
    <section className="diff-view" aria-label={i18n.t("chat.diff.title", { path: name })}>
      <header className="changes-head">
        <div>
          <h2>
            <FileIcon name={fileIcon(head.file.path)} />
            <b>{name}</b>
            <StateLetter i18n={i18n} state={head.file.state} />
          </h2>
          <p>
            {where === "" ? null : <code title={where}>{where}</code>}
            <ChangeCount changes={countOf([diff ?? head.file])} />
            {gone && !old ? <span className="dv-gone">{i18n.t("chat.diff.gone")}</span> : null}
          </p>
        </div>
        <span role="status">
          {asking ? (
            <button type="button" className="btn btn-primary btn-xs" onClick={onClose}>
              {i18n.t("chat.diff.asking")}
            </button>
          ) : null}
        </span>
        {diff === null ? null : (
          <>
            <Tip label={i18n.t("chat.diff.up")}>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label={i18n.t("chat.diff.up")}
                onClick={() => jump(-1)}
              >
                <ArrowUp className="icon-sm" />
              </button>
            </Tip>
            <Tip label={i18n.t("chat.diff.down")}>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label={i18n.t("chat.diff.down")}
                onClick={() => jump(1)}
              >
                <ArrowDown className="icon-sm" />
              </button>
            </Tip>
          </>
        )}
        {!wide || diff === null || ONE_SIDED.has(head.file.state) ? null : (
          <Tip label={i18n.t(asksTwo ? "chat.diff.one" : "chat.diff.two")}>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={i18n.t(asksTwo ? "chat.diff.one" : "chat.diff.two")}
              onClick={changeColumns}
            >
              {asksTwo ? <Rows2 className="icon-sm" /> : <Columns2 className="icon-sm" />}
            </button>
          </Tip>
        )}
        <Tip label={i18n.t("chat.worktree.close")}>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label={i18n.t("chat.worktree.close")}
            onClick={onClose}
          >
            <X className="icon-sm" />
          </button>
        </Tip>
      </header>
      <ProblemNote problem={drawn?.problem ?? null} />
      <div className="dv-frame">
        <section
          className="dv-body"
          ref={body}
          aria-label={name}
          aria-busy={drawn === null || undefined}
          style={measures}
          tabIndex={-1}
        >
          {slow ? (
            <p className="dv-none" role="status">
              <LoaderCircle className="icon-sm spin" />
            </p>
          ) : diff === null ? null : (
            <DiffPanes panes={panes} far={far} colors={drawn?.colors ?? null} onOpen={onOpen} />
          )}
          {drawn?.note == null ? null : <p className="dv-none">{i18n.t(`chat.worktree.${drawn.note}`)}</p>}
        </section>
        {diff === null ? null : <DiffRuler panes={panes} />}
      </div>
    </section>,
    home,
  );
}
