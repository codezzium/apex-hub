import type { Workspace } from "@apex-hub/protocol";
import type { I18n } from "@apex-hub/web-kit";
import { useCallback, useMemo, useRef } from "react";
import type { PaintCode } from "./code-painter";
import { CodeView, type OpenedFile } from "./code-view";
import { DiffView, type PickedFile } from "./diff-view";
import { pathOf } from "./file-rows";
import { FilesTab, type KeptFiles, NO_FILES, type Reread } from "./files-tab";
import { HistoryTab, type KeptHistory, NO_HISTORY } from "./history-tab";
import type { SidePort } from "./side-port";
import type { SideTab } from "./side-tabs";
import { fileKey } from "./use-tree";

export type Viewed =
  | { readonly kind: "diff"; readonly picked: PickedFile }
  | { readonly kind: "file"; readonly opened: OpenedFile };

export interface KeptChanges {
  readonly tree: Workspace | null;
  readonly closed: ReadonlySet<string>;
  readonly files: KeptFiles;
  readonly history: KeptHistory;
}

const KEPT_PLACES = 20;
export const NOTHING_KEPT: KeptChanges = {
  tree: null,
  closed: new Set(),
  files: NO_FILES,
  history: NO_HISTORY,
};

export function keep(kept: Map<string, KeptChanges>, place: string, some: Partial<KeptChanges>): void {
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

export interface SideSpot {
  readonly i18n: I18n;
  readonly port: SidePort;
  readonly cwd: string;
  readonly place: string;
  readonly kept: Map<string, KeptChanges>;
}

export function pickedKey(viewed: Viewed | null): string | null {
  return viewed?.kind !== "diff"
    ? null
    : fileKey(viewed.picked.commit ?? viewed.picked.repo, viewed.picked.file.path);
}

export function SideList({
  i18n,
  port,
  cwd,
  place,
  kept,
  tab,
  tree,
  viewed,
  reread,
  onView,
}: SideSpot & {
  readonly tab: Exclude<SideTab, "changes">;
  readonly tree: Workspace | null;
  readonly viewed: Viewed | null;
  readonly reread: { current: Reread | null };
  readonly onView: (viewed: Viewed) => void;
}) {
  const files = useCallback((next: KeptFiles) => keep(kept, place, { files: next }), [kept, place]);
  const history = useCallback((next: KeptHistory) => keep(kept, place, { history: next }), [kept, place]);
  const onFile = useCallback(
    (path: string) => onView({ kind: "file", opened: { path, line: null } }),
    [onView],
  );
  const onPick = useCallback((picked: PickedFile) => onView({ kind: "diff", picked }), [onView]);
  const now = kept.get(place) ?? NOTHING_KEPT;
  const spot = { i18n, port, tree, reread };
  return tab === "files" ? (
    <FilesTab
      {...spot}
      folder={cwd.slice(cwd.replace(/\/+$/, "").lastIndexOf("/") + 1) || cwd}
      kept={now.files}
      current={
        viewed === null
          ? null
          : viewed.kind === "file"
            ? viewed.opened.path
            : viewed.picked.commit === undefined
              ? pathOf(viewed.picked)
              : null
      }
      onKeep={files}
      onFile={onFile}
    />
  ) : (
    <HistoryTab {...spot} kept={now.history} current={pickedKey(viewed)} onKeep={history} onPick={onPick} />
  );
}

const sameFile = (picked: PickedFile, tree: Workspace | null) =>
  tree?.repos.find(({ name }) => name === picked.repo)?.files.find(({ path }) => path === picked.file.path);

export function SideViewer({
  i18n,
  port,
  cwd,
  tree,
  viewed,
  asking,
  paint,
  place,
  onView,
  onClose,
}: Pick<SideSpot, "i18n" | "port" | "cwd"> & {
  readonly tree: Workspace | null;
  readonly viewed: Viewed;
  readonly asking: boolean;
  readonly paint?: PaintCode | undefined;
  readonly place?: Element | null;
  readonly onView: (viewed: Viewed) => void;
  readonly onClose: () => void;
}) {
  const spot = {
    i18n,
    port,
    tree,
    asking,
    onClose,
    ...(paint === undefined ? {} : { paint }),
    ...(place === undefined ? {} : { place }),
  };
  const latest = useRef(onView);
  latest.current = onView;
  const shows = useMemo(
    () => ({
      file: (opened: OpenedFile) => latest.current({ kind: "file", opened }),
      diff: (picked: PickedFile) => latest.current({ kind: "diff", picked }),
    }),
    [],
  );
  if (viewed.kind === "file") {
    return <CodeView {...spot} cwd={cwd} opened={viewed.opened} onDiff={shows.diff} onFile={shows.file} />;
  }
  const { picked } = viewed;
  const past = picked.commit !== undefined;
  const now = past ? undefined : sameFile(picked, tree);
  const there = !past && (now ?? picked.file).state !== "deleted";
  return (
    <DiffView
      {...spot}
      picked={now === undefined ? picked : { ...picked, file: now }}
      gone={!past && now === undefined}
      {...(there ? { onFile: () => shows.file({ path: pathOf(picked), line: null }) } : {})}
    />
  );
}
