import type { ChangedFile, SessionItem, Workspace } from "@apex-hub/protocol";
import { type I18n, ProblemNote, Tip } from "@apex-hub/web-kit";
import { X } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { PaintCode } from "./code-painter";
import { DiffView, type PickedFile } from "./diff-view";
import { followTree, type TreeFollower } from "./follow-tree";
import { emptyText, FileLabel, folded, isBare, RefreshButton, RepoList, Summary } from "./repo-list";
import { fileKey, useTree, type WorktreePort } from "./use-tree";

export interface KeptChanges {
  readonly tree: Workspace | null;
  readonly closed: ReadonlySet<string>;
}

const KEPT_PLACES = 20;
const NOTHING_KEPT: KeptChanges = { tree: null, closed: new Set() };

function keep(kept: Map<string, KeptChanges>, place: string, some: Partial<KeptChanges>): void {
  const next = { ...(kept.get(place) ?? NOTHING_KEPT), ...some };
  kept.delete(place);
  kept.set(place, next);
  for (const oldest of kept.keys()) {
    if (kept.size <= KEPT_PLACES) {
      return;
    }
    kept.delete(oldest);
  }
}

const endsWork = ({ kind }: SessionItem): boolean => kind === "user" || kind === "result";

export const ChangesDock = memo(function ChangesDock({
  i18n,
  port,
  sessionId,
  place,
  kept,
  items,
  asking = false,
  paint,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: WorktreePort;
  readonly sessionId: string;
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
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [pickedIn, setPickedIn] = useState(sessionId);
  if (pickedIn !== sessionId) {
    setPickedIn(sessionId);
    setPicked(null);
  }
  const box = useRef<HTMLDivElement>(null);
  const follower = useRef<TreeFollower | null>(null);
  useEffect(() => {
    const made = followTree(async () => {
      const next = await load();
      if (next !== null) {
        keep(kept, place, { tree: next });
      }
      return next !== null;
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
  const pickedKey = picked === null ? null : fileKey(picked.repo, picked.file.path);
  const draw = useCallback(
    (repo: string, file: ChangedFile) => (
      <button
        type="button"
        className="changes-line changes-file"
        aria-current={fileKey(repo, file.path) === pickedKey || undefined}
        onClick={() => setPicked({ repo, file })}
      >
        <FileLabel i18n={i18n} file={file} numbers={numbersOf(repo, file)} />
      </button>
    ),
    [i18n, numbersOf, pickedKey],
  );
  const closeFile = useCallback((): void => {
    box.current?.querySelector<HTMLElement>("[aria-current]")?.focus({ preventScroll: true });
    setPicked(null);
  }, []);
  const now =
    picked === null
      ? undefined
      : tree?.repos
          .find(({ name }) => name === picked.repo)
          ?.files.find(({ path }) => path === picked.file.path);
  const empty = tree === null || problem !== null ? null : emptyText(i18n, tree);
  return (
    <>
      <header className="changes-head">
        <div>
          <h2>{i18n.t("chat.worktree.title")}</h2>
          <p>
            {tree === null ? null : <Summary i18n={i18n} tree={tree} numbersOf={numbersOf} empty={null} />}
          </p>
        </div>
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
      <div ref={box} className="changes-dock" aria-busy={!answered || undefined}>
        <ProblemNote problem={problem} trying={busy} />
        {empty === null ? null : <p className="changes-empty">{empty}</p>}
        {tree === null || isBare(tree) ? null : (
          <RepoList i18n={i18n} tree={tree} closed={closed} onFold={onFold} draw={draw} />
        )}
      </div>
      {picked === null ? null : (
        <DiffView
          i18n={i18n}
          port={port}
          tree={tree}
          picked={now === undefined ? picked : { repo: picked.repo, file: now }}
          gone={now === undefined}
          asking={asking}
          {...(paint === undefined ? {} : { paint })}
          onClose={closeFile}
        />
      )}
    </>
  );
});
