import type { Changes } from "@apex-hub/core-transcript";
import type { ChangedFile, ChangeState, FilePatch, Worktree } from "@apex-hub/protocol";
import {
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  Tip,
  useLater,
  WaitIcon,
} from "@apex-hub/web-kit";
import { ChevronRight, GitBranch, LoaderCircle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ChangeCount, ChangedLines } from "./changed-lines";
import { parseUnifiedPatch, shownPath } from "./patch-lines";

export interface WorktreePort {
  list(): Promise<Worktree>;
  patch(path: string, from: string | null): Promise<FilePatch>;
}

interface Answer {
  readonly tree: Worktree;
  readonly changes: Changes | null;
  readonly note: "same" | "binary" | "long" | null;
  readonly problem: Problem | null;
}

type Numbers = Pick<ChangedFile, "added" | "removed">;

interface Counted {
  readonly tree: Worktree | null;
  readonly byPath: ReadonlyMap<string, Numbers>;
}

const NOTHING_READ: Counted = { tree: null, byPath: new Map() };

const INNER_MOST = 20;
const LETTERS: Readonly<Record<ChangeState, string>> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflict: "C",
};

function countOf(files: readonly Numbers[]): Changes {
  const sum = (side: "added" | "removed"): number =>
    files.reduce((total, file) => total + (file[side] ?? 0), 0);
  return { runs: [], added: sum("added"), removed: sum("removed"), hidden: 0, cut: false, short: true };
}

function answerOf(tree: Worktree, { patch, cut, binary }: FilePatch): Answer {
  const changes = parseUnifiedPatch(patch);
  return {
    tree,
    changes: cut && changes !== null ? { ...changes, hidden: 0 } : changes,
    note: binary ? "binary" : cut ? "long" : changes === null ? "same" : null,
    problem: null,
  };
}

function FileRow({
  i18n,
  port,
  tree,
  file,
  numbers,
  onRead,
}: {
  readonly i18n: I18n;
  readonly port: WorktreePort;
  readonly tree: Worktree;
  readonly file: ChangedFile;
  readonly numbers: Numbers;
  readonly onRead: (tree: Worktree, path: string, numbers: Numbers) => void;
}) {
  const { path, from, state } = file;
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  useEffect(() => {
    if (!open) {
      setAnswer((last) => (last?.tree === tree ? { ...last, problem: null } : null));
      return;
    }
    let wanted = true;
    setAsking(true);
    port.patch(path, from).then(
      (patch) => {
        if (wanted) {
          const next = answerOf(tree, patch);
          setAnswer(next);
          setAsking(false);
          if (next.note !== "long") {
            onRead(tree, path, { added: next.changes?.added ?? 0, removed: next.changes?.removed ?? 0 });
          }
        }
      },
      (error: unknown) => {
        if (wanted) {
          const problem = problemText(i18n, error);
          setAnswer((last) => ({ ...(last ?? { tree, changes: null, note: null }), problem }));
          setAsking(false);
        }
      },
    );
    return () => {
      wanted = false;
    };
  }, [i18n, port, tree, open, path, from, onRead]);
  const shown = shownPath(path);
  const slash = shown.lastIndexOf("/");
  const places = [
    slash > 0 ? shown.slice(0, slash) : null,
    from && i18n.t("chat.worktree.from", { path: shownPath(from) }),
  ];
  const place = places.filter((part) => part !== null).join(" · ");
  const word = i18n.t(`chat.worktree.state.${state}`);
  const waiting = open && asking;
  return (
    <li>
      <details
        className="fold"
        open={open}
        aria-busy={waiting || undefined}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="fold-line">
          <span className="changes-state" data-state={state} title={word} aria-hidden="true">
            {LETTERS[state]}
          </span>
          <span className="say">{word}</span>
          <b>{shown.slice(slash + 1)}</b>
          {place === "" ? null : <code>{place}</code>}
          <ChangeCount changes={countOf([numbers])} />
          <WaitIcon busy={waiting} icon={ChevronRight} small />
        </summary>
        {!open || answer === null ? null : (
          <>
            {answer.changes === null ? null : (
              <ChangedLines i18n={i18n} path={shown} changes={answer.changes} />
            )}
            {answer.note === null ? null : (
              <p className="fold-note">{i18n.t(`chat.worktree.${answer.note}`)}</p>
            )}
            <ProblemNote problem={answer.problem} />
          </>
        )}
      </details>
    </li>
  );
}

function innerNames({ inner }: Worktree): string {
  return inner.map(shownPath).join(", ") + (inner.length < INNER_MOST ? "" : ", …");
}

function Summary({
  i18n,
  tree,
  numbers,
}: {
  readonly i18n: I18n;
  readonly tree: Worktree;
  readonly numbers: readonly Numbers[];
}) {
  const n = tree.files.length + tree.more;
  return (
    <>
      {tree.branch === null ? null : (
        <span className="changes-branch">
          <GitBranch className="icon-xs" aria-hidden />
          <code>{shownPath(tree.branch)}</code>
        </span>
      )}
      {n === 0 ? (
        <span>{i18n.t(tree.git ? "chat.worktree.none" : "chat.worktree.noGit")}</span>
      ) : (
        <span>{i18n.t(n === 1 ? "chat.worktree.files.one" : "chat.worktree.files.other", { n })}</span>
      )}
      {n === 0 || tree.more > 0 ? null : <ChangeCount changes={countOf(numbers)} />}
    </>
  );
}

export function ChangesPanel({
  i18n,
  port,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: WorktreePort;
  readonly onClose: () => void;
}) {
  const [list, setList] = useState<Worktree | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(true);
  const [answered, setAnswered] = useState(false);
  const [counted, setCounted] = useState(NOTHING_READ);
  const onRead = useCallback((of: Worktree, path: string, numbers: Numbers): void => {
    setCounted((last) => ({
      tree: of,
      byPath: new Map(last.tree === of ? last.byPath : []).set(path, numbers),
    }));
  }, []);
  const slow = useLater(!answered);
  const load = useCallback((): void => {
    const done = (next: Worktree | null, why: Problem | null): void => {
      setList((last) => next ?? last);
      setProblem(why);
      setBusy(false);
      setAnswered(true);
    };
    port.list().then(
      (next) => done(next, null),
      (error: unknown) => done(null, problemText(i18n, error)),
    );
  }, [i18n, port]);
  useEffect(load, [load]);
  const refresh = (): void => {
    if (!busy) {
      setBusy(true);
      setProblem(null);
      load();
    }
  };
  if (!answered && !slow) {
    return null;
  }
  const tree = slow ? null : list;
  const numbers = (tree?.files ?? []).map(
    (file) => (counted.tree === tree ? counted.byPath.get(file.path) : undefined) ?? file,
  );
  return (
    <Dialog
      title={i18n.t("chat.worktree.title")}
      closeLabel={i18n.t("chat.worktree.close")}
      onClose={onClose}
      className="changes-panel"
    >
      <div className="changes-top">
        <p role="status">{tree === null ? null : <Summary i18n={i18n} tree={tree} numbers={numbers} />}</p>
        <Tip label={i18n.t("chat.worktree.refresh")}>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label={i18n.t("chat.worktree.refresh")}
            aria-busy={busy || undefined}
            onClick={refresh}
          >
            {slow ? <LoaderCircle className="icon-sm spin" /> : <WaitIcon busy={busy} icon={RefreshCw} />}
          </button>
        </Tip>
      </div>
      <ProblemNote problem={slow ? null : problem} trying={busy} />
      {tree === null || tree.files.length + tree.inner.length + tree.more === 0 ? null : (
        <div className="changes-files">
          {tree.files.length === 0 ? null : (
            <ul>
              {tree.files.map((file, index) => (
                <FileRow
                  key={file.path}
                  i18n={i18n}
                  port={port}
                  tree={tree}
                  file={file}
                  numbers={numbers[index] ?? file}
                  onRead={onRead}
                />
              ))}
            </ul>
          )}
          {tree.more === 0 ? null : (
            <p className="fold-note">{i18n.t("chat.worktree.more", { n: tree.more })}</p>
          )}
          {tree.inner.length === 0 ? null : (
            <p className="fold-note">{i18n.t("chat.worktree.inner", { names: innerNames(tree) })}</p>
          )}
        </div>
      )}
    </Dialog>
  );
}
