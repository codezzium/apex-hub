import type { Changes } from "@apex-hub/core-transcript";
import {
  CHANGE_PARTS,
  type ChangedFile,
  type ChangeState,
  type Repo,
  type Workspace,
} from "@apex-hub/protocol";
import { type I18n, problemLine, problemText, Tip, WaitIcon } from "@apex-hub/web-kit";
import { ChevronRight, FolderGit2, GitBranch, LoaderCircle, RefreshCw } from "lucide-react";
import { type CSSProperties, Fragment, memo, type ReactNode } from "react";
import { ChangeCount } from "./changed-lines";
import { FileIcon, fileIcon, folderIcon } from "./file-icons";
import { treeRows } from "./file-tree";
import { shownPath } from "./patch-lines";
import { fileKey, type Numbers, type NumbersOf, soleRepo, type TreeReading } from "./use-tree";

const INNER_MOST = 20;
const LETTERS: Readonly<Record<ChangeState, string>> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflict: "!",
};

export function countOf(files: readonly Numbers[]): Changes {
  const sum = (side: "added" | "removed"): number =>
    files.reduce((total, file) => total + (file[side] ?? 0), 0);
  return { runs: [], added: sum("added"), removed: sum("removed"), hidden: 0, cut: false, short: true };
}

const sizeOf = ({ files, more }: Pick<Repo, "files" | "more">): number => files.length + more;

export function splitPath(path: string): readonly [folder: string, name: string] {
  const shown = shownPath(path);
  const slash = shown.lastIndexOf("/");
  return [slash > 0 ? shown.slice(0, slash) : "", shown.slice(slash + 1)];
}

export function StateLetter({ i18n, state }: { readonly i18n: I18n; readonly state: ChangeState }) {
  const word = i18n.t(`chat.worktree.state.${state}`);
  return (
    <>
      <span className="changes-state" data-state={state} title={word} aria-hidden="true">
        {LETTERS[state]}
      </span>
      <span className="say">{word}</span>
    </>
  );
}

export function FileLabel({
  i18n,
  file: { path, from, state },
  numbers,
}: {
  readonly i18n: I18n;
  readonly file: ChangedFile;
  readonly numbers: Numbers;
}) {
  return (
    <>
      <FileIcon name={fileIcon(path)} />
      <b data-state={state} title={shownPath(path)}>
        {splitPath(path)[1]}
      </b>
      {from === null ? null : <code>{i18n.t("chat.worktree.from", { path: shownPath(from) })}</code>}
      <ChangeCount changes={countOf([numbers])} />
      <StateLetter i18n={i18n} state={state} />
    </>
  );
}

export function Branch({ name }: { readonly name: string | null }) {
  return name === null ? null : (
    <span className="changes-branch">
      <GitBranch className="icon-xs" aria-hidden />
      <code>{shownPath(name)}</code>
    </span>
  );
}

export function emptyText(i18n: I18n, tree: Workspace): string | null {
  if (tree.repos.length === 0) {
    return i18n.t("chat.worktree.noGit");
  }
  const sole = soleRepo(tree);
  return sole === null || sizeOf(sole) > 0 ? null : i18n.t("chat.worktree.none");
}

export function Summary({
  i18n,
  tree,
  numbersOf,
  empty = emptyText(i18n, tree),
}: {
  readonly i18n: I18n;
  readonly tree: Workspace;
  readonly numbersOf: NumbersOf;
  readonly empty?: string | null;
}) {
  const sole = soleRepo(tree);
  const repos = tree.repos.length + tree.more;
  const n = tree.repos.reduce((total, repo) => total + sizeOf(repo), 0);
  const whole = tree.repos.every(({ more }) => more === 0);
  const numbers = tree.repos.flatMap(({ name, files }) => files.map((file) => numbersOf(name, file)));
  return (
    <>
      <Branch name={sole?.branch ?? null} />
      {sole !== null || repos === 0 ? null : (
        <span>
          {i18n.t(repos === 1 ? "chat.worktree.repos.one" : "chat.worktree.repos.other", { n: repos })}
        </span>
      )}
      {n === 0 ? (
        empty && <span>{empty}</span>
      ) : (
        <span>{i18n.t(n === 1 ? "chat.worktree.files.one" : "chat.worktree.files.other", { n })}</span>
      )}
      {n === 0 || !whole ? null : <ChangeCount changes={countOf(numbers)} />}
    </>
  );
}

export function RefreshButton({
  i18n,
  busy,
  slow,
  onPress,
}: Pick<TreeReading, "busy" | "slow"> & { readonly i18n: I18n; readonly onPress: () => void }) {
  return (
    <Tip label={i18n.t("chat.worktree.refresh")}>
      <button
        type="button"
        className="btn btn-ghost btn-icon"
        aria-label={i18n.t("chat.worktree.refresh")}
        aria-busy={busy || undefined}
        onClick={onPress}
      >
        {slow ? <LoaderCircle className="icon-sm spin" /> : <WaitIcon busy={busy} icon={RefreshCw} />}
      </button>
    </Tip>
  );
}

export type DrawFile = (repo: string, file: ChangedFile) => ReactNode;

const depthStyle = (depth: number): CSSProperties & Record<"--depth", number> => ({ "--depth": depth });

interface Folds {
  readonly closed: ReadonlySet<string>;
  readonly onFold: (key: string) => void;
}

export function ChangedTree({
  files,
  repo,
  part,
  depth,
  closed,
  onFold,
  draw,
}: Folds & {
  readonly files: readonly ChangedFile[];
  readonly repo: string;
  readonly part: string;
  readonly depth: number;
  readonly draw: DrawFile;
}) {
  const keyOf = (folder: string): string => `${fileKey(repo, part)}\0${folder}`;
  const rows = treeRows(files, (folder) => closed.has(keyOf(folder)));
  return (
    <ul>
      {rows.map((row) =>
        row.kind === "file" ? (
          <li key={`f ${row.file.path}`} className="changes-row" style={depthStyle(depth + row.depth)}>
            {draw(repo, row.file)}
          </li>
        ) : (
          <li key={`d ${row.path}`} className="changes-row" style={depthStyle(depth + row.depth)}>
            <button
              type="button"
              className="changes-line changes-folder"
              aria-expanded={row.open}
              title={shownPath(row.path)}
              onClick={() => onFold(keyOf(row.path))}
            >
              <ChevronRight className="changes-arrow" aria-hidden />
              <FileIcon name={folderIcon(row.path, row.open)} />
              <span className="changes-name">{shownPath(row.name)}</span>
              <i className="changes-dot" data-state={row.state} />
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

function RepoFiles({
  i18n,
  repo: { name, files, more, inner, problem },
  depth,
  closed,
  onFold,
  draw,
}: Folds & {
  readonly i18n: I18n;
  readonly repo: Repo;
  readonly depth: number;
  readonly draw: DrawFile;
}) {
  const parted = files.some(({ part }) => part !== "work");
  const names = inner.map(shownPath).join(", ") + (inner.length < INNER_MOST ? "" : ", …");
  return (
    <div className="changes-body" style={depthStyle(depth)}>
      {problem === null ? null : (
        <p className="fold-note changes-problem">
          {problemLine(problemText(i18n, { code: "internal", detail: problem }))}
        </p>
      )}
      {CHANGE_PARTS.map((part) => {
        const those = files.filter((file) => file.part === part);
        const key = fileKey(name, part);
        const open = !parted || !closed.has(key);
        return those.length === 0 ? null : (
          <Fragment key={part}>
            {parted ? (
              <h4 className="changes-row" style={depthStyle(depth)}>
                <button
                  type="button"
                  className="changes-line changes-part"
                  aria-expanded={open}
                  onClick={() => onFold(key)}
                >
                  <ChevronRight className="changes-arrow" aria-hidden />
                  <span className="changes-name">{i18n.t(`chat.worktree.part.${part}`)}</span>
                  <span className="changes-size">{those.length}</span>
                </button>
              </h4>
            ) : null}
            {open ? (
              <ChangedTree
                files={those}
                repo={name}
                part={part}
                depth={depth + (parted ? 1 : 0)}
                closed={closed}
                onFold={onFold}
                draw={draw}
              />
            ) : null}
          </Fragment>
        );
      })}
      {more === 0 ? null : <p className="fold-note">{i18n.t("chat.worktree.more", { n: more })}</p>}
      {inner.length === 0 ? null : <p className="fold-note">{i18n.t("chat.worktree.inner", { names })}</p>}
    </div>
  );
}

export const isBare = (tree: Workspace): boolean => {
  const sole = soleRepo(tree);
  return tree.repos.length === 0 || (sole !== null && sizeOf(sole) + sole.inner.length === 0);
};

export const RepoList = memo(function RepoList({
  i18n,
  tree,
  closed,
  onFold,
  draw,
}: {
  readonly i18n: I18n;
  readonly tree: Workspace;
  readonly closed: ReadonlySet<string>;
  readonly onFold: (repo: string) => void;
  readonly draw: DrawFile;
}) {
  const sole = soleRepo(tree);
  if (sole !== null) {
    return (
      <div className="changes-files">
        <RepoFiles i18n={i18n} repo={sole} depth={0} closed={closed} onFold={onFold} draw={draw} />
      </div>
    );
  }
  return (
    <div className="changes-files" data-repos="">
      {tree.repos.map((repo) => {
        const { name, branch, inner, problem } = repo;
        const size = sizeOf(repo);
        const bare = size + inner.length === 0 && problem === null;
        const open = !bare && !closed.has(name);
        const label = (
          <>
            <FolderGit2 className="changes-repo-icon" aria-hidden />
            <b className="changes-name">{shownPath(name === "" ? tree.folder : name)}</b>
            <Branch name={branch} />
            {size === 0 ? null : <span className="changes-size">{size}</span>}
          </>
        );
        return (
          <section key={name} className="changes-repo">
            <h3>
              {bare ? (
                <span className="changes-line changes-repo-line" data-bare="">
                  {label}
                </span>
              ) : (
                <button
                  type="button"
                  className="changes-line changes-repo-line"
                  aria-expanded={open}
                  onClick={() => onFold(name)}
                >
                  <ChevronRight className="changes-arrow" aria-hidden />
                  {label}
                </button>
              )}
            </h3>
            {open ? (
              <RepoFiles i18n={i18n} repo={repo} depth={1} closed={closed} onFold={onFold} draw={draw} />
            ) : null}
          </section>
        );
      })}
      {tree.more === 0 ? null : (
        <p className="fold-note">{i18n.t("chat.worktree.moreRepos", { n: tree.more })}</p>
      )}
    </div>
  );
});

export function folded(closed: ReadonlySet<string>, repo: string): ReadonlySet<string> {
  return new Set(closed.has(repo) ? [...closed].filter((other) => other !== repo) : [...closed, repo]);
}
