import type { Changes } from "@apex-hub/core-transcript";
import type { ChangedFile, FilePatch, Workspace } from "@apex-hub/protocol";
import { Dialog, type I18n, type Problem, ProblemNote, problemText, WaitIcon } from "@apex-hub/web-kit";
import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChangedLines } from "./changed-lines";
import type { Reread } from "./files-tab";
import { parseUnifiedPatch, shownPath } from "./patch-lines";
import { FileLabel, folded, isBare, RefreshButton, RepoList, Summary } from "./repo-list";
import { SideTabs, useSideTab } from "./side-tabs";
import { keep, SideList, type SideSpot, SideViewer, type Viewed } from "./side-views";
import { type Numbers, type OnRead, useTree, type WorktreePort } from "./use-tree";

interface Answer {
  readonly tree: Workspace;
  readonly changes: Changes | null;
  readonly note: "same" | "binary" | "long" | null;
  readonly problem: Problem | null;
}

const NONE_CLOSED: ReadonlySet<string> = new Set();

function answerOf(tree: Workspace, { patch, cut, binary }: FilePatch): Answer {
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
  repo,
  file,
  numbers,
  onRead,
}: {
  readonly i18n: I18n;
  readonly port: WorktreePort;
  readonly tree: Workspace;
  readonly repo: string;
  readonly file: ChangedFile;
  readonly numbers: Numbers;
  readonly onRead: OnRead;
}) {
  const { path, from } = file;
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
    port.patch({ repo, path, from, whole: false }).then(
      (patch) => {
        if (wanted) {
          const next = answerOf(tree, patch);
          setAnswer(next);
          setAsking(false);
          if (next.note !== "long") {
            onRead(tree, repo, path, {
              added: next.changes?.added ?? 0,
              removed: next.changes?.removed ?? 0,
            });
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
  }, [i18n, port, tree, open, repo, path, from, onRead]);
  const waiting = open && asking;
  return (
    <details
      className="fold"
      open={open}
      aria-busy={waiting || undefined}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="changes-line">
        <FileLabel i18n={i18n} file={file} numbers={numbers} />
        <WaitIcon busy={waiting} icon={ChevronRight} small />
      </summary>
      {!open || answer === null ? null : (
        <>
          {answer.changes === null ? null : (
            <ChangedLines i18n={i18n} path={shownPath(path)} changes={answer.changes} />
          )}
          {answer.note === null ? null : (
            <p className="fold-note">{i18n.t(`chat.worktree.${answer.note}`)}</p>
          )}
          <ProblemNote problem={answer.problem} />
        </>
      )}
    </details>
  );
}

export function ChangesPanel({
  i18n,
  port,
  cwd,
  place,
  kept,
  onClose,
}: SideSpot & { readonly onClose: () => void }) {
  const { tree, numbersOf, onRead, problem, busy, answered, slow, load, wait } = useTree(i18n, port);
  const [tab, setTab] = useSideTab();
  const [viewed, setViewed] = useState<Viewed | null>(null);
  const reread = useRef<Reread | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [closed, setClosed] = useState(NONE_CLOSED);
  const onFold = useCallback((repo: string) => setClosed((last) => folded(last, repo)), []);
  useEffect(() => {
    void load().then((next) => (next === null ? undefined : keep(kept, place, { tree: next })));
  }, [load, kept, place]);
  const draw = useCallback(
    (repo: string, file: ChangedFile) =>
      tree === null ? null : (
        <FileRow
          i18n={i18n}
          port={port}
          tree={tree}
          repo={repo}
          file={file}
          numbers={numbersOf(repo, file)}
          onRead={onRead}
        />
      ),
    [i18n, port, tree, numbersOf, onRead],
  );
  const refresh = (): void => {
    if (!busy) {
      wait();
      void load();
      void reread.current?.();
    }
  };
  const closeFile = useCallback((): void => {
    box.current
      ?.closest(".dialog")
      ?.querySelector<HTMLElement>("[aria-current]")
      ?.focus({ preventScroll: true });
    setViewed(null);
  }, []);
  const changed = tree?.repos.reduce((sum, { files, more }) => sum + files.length + more, 0) ?? 0;
  if (!answered && !slow) {
    return null;
  }
  return (
    <Dialog
      title={i18n.t("chat.side.title")}
      closeLabel={i18n.t("chat.worktree.close")}
      onClose={onClose}
      className="changes-panel"
    >
      <div className="changes-top" ref={box}>
        <SideTabs i18n={i18n} tab={tab} changed={changed} onTab={setTab} />
        <RefreshButton i18n={i18n} busy={busy} slow={slow} onPress={refresh} />
      </div>
      {tab === "changes" ? (
        <>
          <p className="xp-bar" role="status">
            {tree === null ? null : <Summary i18n={i18n} tree={tree} numbersOf={numbersOf} />}
          </p>
          <ProblemNote problem={problem} trying={busy} />
          {tree === null || isBare(tree) ? null : (
            <RepoList i18n={i18n} tree={tree} closed={closed} onFold={onFold} draw={draw} />
          )}
        </>
      ) : (
        <SideList
          key={tab}
          i18n={i18n}
          port={port}
          cwd={cwd}
          place={place}
          kept={kept}
          tab={tab}
          tree={tree}
          viewed={viewed}
          reread={reread}
          onView={setViewed}
        />
      )}
      {viewed === null ? null : (
        <SideViewer
          i18n={i18n}
          port={port}
          cwd={cwd}
          tree={tree}
          viewed={viewed}
          asking={false}
          place={box.current?.closest(".dialog") ?? null}
          onView={setViewed}
          onClose={closeFile}
        />
      )}
    </Dialog>
  );
}
