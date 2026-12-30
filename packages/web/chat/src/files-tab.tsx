import type { Workspace } from "@apex-hub/protocol";
import { FOLDERS_AT_ONCE, type Listing } from "@apex-hub/protocol/explorer";
import { type I18n, type Problem, ProblemNote, problemText, Tip, useLater } from "@apex-hub/web-kit";
import { ChevronRight, CopyMinus, LoaderCircle } from "lucide-react";
import {
  type CSSProperties,
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FileIcon, fileIcon, folderIcon, loadIcons } from "./file-icons";
import { type ListRow, listRows, marksIn, type NoteRow, openFolders } from "./file-rows";
import { shownPath } from "./patch-lines";
import { StateLetter } from "./repo-list";
import type { SidePort } from "./side-port";
import { onTreeKey } from "./tree-keys";

export interface KeptFiles {
  readonly listings: ReadonlyMap<string, Listing>;
  readonly open: ReadonlySet<string>;
  readonly top: number;
}

export const NO_FILES: KeptFiles = { listings: new Map(), open: new Set(), top: 0 };

export type Reread = () => Promise<boolean>;

const NO_WAIT: ReadonlySet<string> = new Set();
const depthStyle = (depth: number): CSSProperties & Record<"--depth", number> => ({ "--depth": depth });

function merged(last: ReadonlyMap<string, Listing>, read: readonly Listing[]): ReadonlyMap<string, Listing> {
  const next = new Map(last);
  let changed = false;
  for (const listing of read) {
    const old = last.get(listing.folder);
    if (listing.state === "gone") {
      changed = next.delete(listing.folder) || changed;
    } else if (old === undefined || JSON.stringify(old) !== JSON.stringify(listing)) {
      next.set(listing.folder, listing);
      changed = true;
    }
  }
  return changed ? next : last;
}

function Arrow({ busy }: { readonly busy: boolean }) {
  return useLater(busy) ? (
    <LoaderCircle className="changes-arrow spin" aria-hidden />
  ) : (
    <ChevronRight className="changes-arrow" aria-hidden />
  );
}

function Row({
  i18n,
  row: { path, name, depth, kind, open, link, ignored, state },
  current,
  waiting,
  onFolder,
  onFile,
}: {
  readonly i18n: I18n;
  readonly row: ListRow;
  readonly current: boolean;
  readonly waiting: boolean;
  readonly onFolder: (path: string) => void;
  readonly onFile: (path: string) => void;
}) {
  const shown = shownPath(name);
  return (
    <li className="changes-row" style={depthStyle(depth)} data-ignored={ignored || undefined}>
      {kind === "folder" ? (
        <button
          type="button"
          className="changes-line changes-folder"
          aria-expanded={open}
          aria-busy={waiting || undefined}
          title={shownPath(path)}
          data-link={link || undefined}
          onClick={() => onFolder(path)}
        >
          <Arrow busy={waiting} />
          <FileIcon name={folderIcon(name, open)} />
          <span className="changes-name" data-state={state ?? undefined}>
            {shown}
          </span>
          {state === null ? null : <i className="changes-dot" data-state={state} />}
        </button>
      ) : (
        <button
          type="button"
          className="changes-line changes-file"
          aria-current={current || undefined}
          title={shownPath(path)}
          data-link={link || undefined}
          onClick={() => onFile(path)}
        >
          <FileIcon name={fileIcon(name)} />
          <span className="changes-name" data-state={state ?? undefined}>
            {shown}
          </span>
          {state === null ? null : <StateLetter i18n={i18n} state={state} />}
        </button>
      )}
    </li>
  );
}

const isNote = (row: ListRow | NoteRow): row is NoteRow =>
  row.kind === "empty" || row.kind === "denied" || row.kind === "more";

export const FilesTab = memo(function FilesTab({
  i18n,
  port,
  folder,
  tree,
  kept,
  current,
  reread,
  onKeep,
  onFile,
}: {
  readonly i18n: I18n;
  readonly port: SidePort;
  readonly folder: string;
  readonly tree: Workspace | null;
  readonly kept: KeptFiles;
  readonly current: string | null;
  readonly reread: RefObject<Reread | null>;
  readonly onKeep: (files: KeptFiles) => void;
  readonly onFile: (path: string) => void;
}) {
  const [listings, setListings] = useState(kept.listings);
  const [open, setOpen] = useState(kept.open);
  const [waiting, setWaiting] = useState(NO_WAIT);
  const [problem, setProblem] = useState<Problem | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const top = useRef(kept.top);
  const now = useRef({ listings, open });
  now.current = { listings, open };
  const latest = useRef(port);
  latest.current = port;
  const read = useCallback(
    (folders: readonly string[]): Promise<boolean> =>
      Promise.all([latest.current.listing(folders.slice(0, FOLDERS_AT_ONCE)), loadIcons()]).then(
        ([found]) => {
          setListings((last) => merged(last, found));
          setProblem(null);
          return true;
        },
        (error: unknown) => {
          setProblem(problemText(i18n, error));
          return false;
        },
      ),
    [i18n],
  );
  useEffect(() => {
    const again: Reread = () => read(openFolders(now.current.listings, now.current.open));
    reread.current = again;
    void again();
    return () => {
      reread.current = null;
    };
  }, [read, reread]);
  useEffect(() => onKeep({ listings, open, top: top.current }), [onKeep, listings, open]);
  useLayoutEffect(() => {
    const element = box.current;
    if (element !== null) {
      element.scrollTop = top.current;
    }
  }, []);
  const onFolder = useCallback(
    (path: string): void => {
      const { open: opened, listings: known } = now.current;
      if (opened.has(path) && known.has(path)) {
        setOpen(new Set([...opened].filter((other) => other !== path)));
        return;
      }
      setOpen(new Set([...opened, path]));
      setWaiting((last) => new Set([...last, path]));
      void read([path]).finally(() =>
        setWaiting((last) => new Set([...last].filter((other) => other !== path))),
      );
    },
    [read],
  );
  const marks = useMemo(() => marksIn(tree), [tree]);
  const rows = useMemo(() => listRows(listings, open, marks), [listings, open, marks]);
  const starting = !listings.has("") && problem === null;
  const slow = useLater(starting);
  return (
    <>
      <div className="xp-bar">
        <b className="xp-place" title={shownPath(folder)}>
          {shownPath(folder)}
        </b>
        <Tip label={i18n.t("chat.files.collapse")}>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label={i18n.t("chat.files.collapse")}
            disabled={open.size === 0}
            onClick={() => setOpen(new Set())}
          >
            <CopyMinus className="icon-sm" />
          </button>
        </Tip>
      </div>
      <ProblemNote problem={problem} />
      <div
        ref={box}
        className="changes-files xp-files"
        role="tabpanel"
        aria-busy={starting || undefined}
        onKeyDown={onTreeKey}
        onScroll={(event) => {
          top.current = event.currentTarget.scrollTop;
          onKeep({ ...now.current, top: top.current });
        }}
      >
        {slow ? (
          <p className="dv-none" role="status">
            {i18n.t("chat.files.reading")}
          </p>
        ) : (
          <ul>
            {rows.map((row) =>
              isNote(row) ? (
                <li key={`${row.kind} ${row.path}`} className="changes-row" style={depthStyle(row.depth)}>
                  <p className="fold-note">{i18n.t(`chat.files.${row.kind}`, { n: row.count })}</p>
                </li>
              ) : (
                <Row
                  key={row.path}
                  i18n={i18n}
                  row={row}
                  current={row.path === current}
                  waiting={waiting.has(row.path)}
                  onFolder={onFolder}
                  onFile={onFile}
                />
              ),
            )}
          </ul>
        )}
      </div>
    </>
  );
});
