import type { ChangedFile, SessionItem } from "@apex-hub/protocol";
import { type I18n, ProblemNote, Tip } from "@apex-hub/web-kit";
import { X } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { PaintCode } from "./code-painter";
import type { Reread } from "./files-tab";
import { followTree, type TreeFollower } from "./follow-tree";
import { emptyText, FileLabel, folded, isBare, RefreshButton, RepoList, Summary } from "./repo-list";
import type { SidePort } from "./side-port";
import { SideTabs, useSideTab } from "./side-tabs";
import {
  type KeptChanges,
  keep,
  NOTHING_KEPT,
  pickedKey,
  SideList,
  SideViewer,
  type Viewed,
} from "./side-views";
import { onTreeKey } from "./tree-keys";
import { fileKey, useTree } from "./use-tree";

const endsWork = ({ kind }: SessionItem): boolean => kind === "user" || kind === "result";

export const ChangesDock = memo(function ChangesDock({
  i18n,
  port,
  sessionId,
  cwd,
  place,
  kept,
  items,
  asking = false,
  paint,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: SidePort;
  readonly sessionId: string;
  readonly cwd: string;
  readonly place: string;
  readonly kept: Map<string, KeptChanges>;
  readonly items: readonly SessionItem[] | null;
  readonly asking?: boolean;
  readonly paint?: PaintCode;
  readonly onClose: () => void;
}) {
  const { tree, numbersOf, problem, busy, answered, slow, load, wait } = useTree(
    i18n,
    port,
    kept.get(place)?.tree,
  );
  const [closed, setClosed] = useState(kept.get(place)?.closed ?? NOTHING_KEPT.closed);
  const [tab, setTab] = useSideTab();
  const [viewed, setViewed] = useState<Viewed | null>(null);
  const [viewedIn, setViewedIn] = useState(sessionId);
  if (viewedIn !== sessionId) {
    setViewedIn(sessionId);
    setViewed(null);
  }
  const reread = useRef<Reread | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const follower = useRef<TreeFollower | null>(null);
  useEffect(() => {
    let started = false;
    const made = followTree(async () => {
      const again = started ? reread.current : null;
      started = true;
      const [next, good] = await Promise.all([load(), again?.() ?? true]);
      if (next !== null) {
        keep(kept, place, { tree: next });
      }
      return next !== null && good;
    });
    follower.current = made;
    made.now();
    return made.stop;
  }, [load, kept, place]);
  useEffect(() => keep(kept, place, { closed }), [kept, place, closed]);
  const work = items === null ? null : (items.findLast(endsWork)?.seq ?? 0);
  const seen = useRef({ sessionId, work });
  useEffect(() => {
    const last = seen.current;
    if (last.sessionId === sessionId && last.work !== null && last.work !== work) {
      follower.current?.ask();
    }
    seen.current = { sessionId, work };
  }, [sessionId, work]);
  const refresh = (): void => {
    if (!busy) {
      wait(true);
      follower.current?.now();
    }
  };
  const close = (): void => {
    (
      document.querySelector<HTMLElement>("[data-active] .topbar-changes") ??
      document.querySelector<HTMLElement>(".topbar-changes")
    )?.focus();
    onClose();
  };
  const onFold = useCallback((repo: string) => setClosed((last) => folded(last, repo)), []);
  const current = pickedKey(viewed);
  const draw = useCallback(
    (repo: string, file: ChangedFile) => (
      <button
        type="button"
        className="changes-line changes-file"
        aria-current={fileKey(repo, file.path) === current || undefined}
        onClick={() => setViewed({ kind: "diff", picked: { repo, file } })}
      >
        <FileLabel i18n={i18n} file={file} numbers={numbersOf(repo, file)} />
      </button>
    ),
    [i18n, numbersOf, current],
  );
  const closeFile = useCallback((): void => {
    box.current?.querySelector<HTMLElement>("[aria-current]")?.focus({ preventScroll: true });
    setViewed(null);
  }, []);
  const changed = tree?.repos.reduce((sum, { files, more }) => sum + files.length + more, 0) ?? 0;
  const empty = tree === null || problem !== null ? null : emptyText(i18n, tree);
  return (
    <>
      <header className="changes-head xp-head">
        <SideTabs i18n={i18n} tab={tab} changed={changed} onTab={setTab} />
        <RefreshButton i18n={i18n} busy={busy} slow={slow} onPress={refresh} />
        <Tip label={i18n.t("chat.worktree.close")}>
          <button
            type="button"
            className="btn btn-ghost btn-icon changes-close"
            aria-label={i18n.t("chat.worktree.close")}
            onClick={close}
          >
            <X className="icon-sm" />
          </button>
        </Tip>
      </header>
      <div
        ref={box}
        className="changes-dock"
        aria-busy={(tab === "changes" && !answered) || undefined}
        {...(tab === "changes" ? { onKeyDown: onTreeKey } : {})}
      >
        {tab === "changes" ? (
          <>
            <p className="xp-bar">
              {tree === null ? null : <Summary i18n={i18n} tree={tree} numbersOf={numbersOf} empty={null} />}
            </p>
            <ProblemNote problem={problem} trying={busy} />
            {empty === null ? null : <p className="changes-empty">{empty}</p>}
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
      </div>
      {viewed === null ? null : (
        <SideViewer
          i18n={i18n}
          port={port}
          cwd={cwd}
          tree={tree}
          viewed={viewed}
          asking={asking}
          paint={paint}
          onView={setViewed}
          onClose={closeFile}
        />
      )}
    </>
  );
});
