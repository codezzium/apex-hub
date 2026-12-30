import type { ChangedFile, Workspace } from "@apex-hub/protocol";
import type { Commit, CommitLog, CommitRef, CommitView } from "@apex-hub/protocol/explorer";
import {
  type I18n,
  type Problem,
  ProblemNote,
  problemLine,
  problemText,
  SelectBox,
  Tip,
  useLater,
} from "@apex-hub/web-kit";
import { ArrowDown, ArrowUp, Cloud, Copy, GitBranch, LoaderCircle, Tag } from "lucide-react";
import {
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PickedFile } from "./diff-view";
import { loadIcons } from "./file-icons";
import { copyWords } from "./file-links";
import type { Reread } from "./files-tab";
import { shownPath } from "./patch-lines";
import { Branch, ChangedTree, emptyText, FileLabel, folded } from "./repo-list";
import type { SidePort } from "./side-port";
import { onTreeKey } from "./tree-keys";
import { fileKey } from "./use-tree";

export interface KeptHistory {
  readonly repo: string | null;
  readonly logs: ReadonlyMap<string, CommitLog>;
  readonly open: ReadonlySet<string>;
  readonly views: ReadonlyMap<string, CommitView>;
  readonly closed: ReadonlySet<string>;
  readonly top: number;
}

export const NO_HISTORY: KeptHistory = {
  repo: null,
  logs: new Map(),
  open: new Set(),
  views: new Map(),
  closed: new Set(),
  top: 0,
};

const SHORT_HASH = 7;
const MINUTE_MS = 60_000;
const KEPT_VIEWS = 100;
const NEAR_PX = 400;

function agoOf(i18n: I18n, now: number, at: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / MINUTE_MS);
  if (minutes < 1) {
    return i18n.t("chat.history.now");
  }
  if (minutes < 60) {
    return i18n.t("chat.history.minutes", { n: minutes });
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return i18n.t("chat.history.hours", { n: hours });
  }
  const days = Math.floor(hours / 24);
  return days < 7
    ? i18n.t("chat.history.days", { n: days })
    : new Date(at).toLocaleDateString(i18n.locale, { day: "2-digit", month: "2-digit", year: "2-digit" });
}

const isNearEnd = ({ scrollTop, scrollHeight, clientHeight }: HTMLElement): boolean =>
  scrollHeight - scrollTop - clientHeight < NEAR_PX;

function joined(old: CommitLog | undefined, first: CommitLog): CommitLog {
  const last = first.commits.at(-1)?.hash;
  const at = old?.commits.findIndex(({ hash }) => hash === last) ?? -1;
  const next =
    old === undefined || at < 0 || at === old.commits.length - 1
      ? first
      : { ...first, commits: [...first.commits, ...old.commits.slice(at + 1)], more: old.more };
  return old !== undefined && JSON.stringify(old) === JSON.stringify(next) ? old : next;
}

const withoutRemote = (name: string): string => name.slice(name.indexOf("/") + 1);

function Refs({ refs }: { readonly refs: readonly CommitRef[] }) {
  const heads = new Set(refs.flatMap(({ kind, name }) => (kind === "head" ? [name] : [])));
  return (
    <>
      {refs.map(({ kind, name }) => {
        const twin = kind === "remote" && heads.has(withoutRemote(name));
        const Icon = kind === "tag" ? Tag : kind === "remote" ? Cloud : GitBranch;
        return (
          <span key={`${kind} ${name}`} className="git-ref" data-kind={kind} title={shownPath(name)}>
            <Icon className="icon-xs" aria-hidden />
            {twin ? <span className="say">{shownPath(name)}</span> : <span>{shownPath(name)}</span>}
          </span>
        );
      })}
    </>
  );
}

function CommitBody({
  i18n,
  repo,
  commit,
  view,
  closed,
  picked,
  onFold,
  onPick,
}: {
  readonly i18n: I18n;
  readonly repo: string;
  readonly commit: Commit;
  readonly view: CommitView | undefined;
  readonly closed: ReadonlySet<string>;
  readonly picked: string | null;
  readonly onFold: (key: string) => void;
  readonly onPick: (picked: PickedFile) => void;
}) {
  const slow = useLater(view === undefined);
  const { hash, author, at } = commit;
  const draw = (_repo: string, file: ChangedFile) => (
    <button
      type="button"
      className="changes-line changes-file"
      aria-current={picked === fileKey(hash, file.path) || undefined}
      onClick={() => onPick({ repo, file, commit: hash })}
    >
      <FileLabel i18n={i18n} file={file} numbers={file} />
    </button>
  );
  if (view === undefined) {
    return slow ? (
      <p className="git-wait" role="status">
        <LoaderCircle className="icon-sm spin" />
      </p>
    ) : null;
  }
  const [subject = "", ...rest] = view.message.split("\n");
  const text = rest.join("\n").trim();
  return (
    <div className="git-body">
      <p className="git-subject">{subject}</p>
      {text === "" ? null : <p className="git-text">{text}</p>}
      <p className="git-facts">
        <span>{author}</span>
        <time dateTime={new Date(at).toISOString()}>
          {new Date(at).toLocaleString(i18n.locale, { dateStyle: "medium", timeStyle: "short" })}
        </time>
        <Tip label={i18n.t("chat.history.copy")}>
          <button
            type="button"
            className="git-hash"
            aria-label={i18n.t("chat.history.copy")}
            onClick={() => void copyWords(i18n, hash, true)}
          >
            {hash.slice(0, SHORT_HASH)}
            <Copy className="icon-xs" aria-hidden />
          </button>
        </Tip>
      </p>
      {view.files.length === 0 ? (
        <p className="fold-note">{i18n.t("chat.history.noFiles")}</p>
      ) : (
        <ChangedTree
          files={view.files}
          repo={hash}
          part=""
          depth={1}
          closed={closed}
          onFold={onFold}
          draw={draw}
        />
      )}
      {view.more === 0 ? null : <p className="fold-note">{i18n.t("chat.worktree.more", { n: view.more })}</p>}
    </div>
  );
}

export const HistoryTab = memo(function HistoryTab({
  i18n,
  port,
  tree,
  kept,
  current,
  reread,
  onKeep,
  onPick,
}: {
  readonly i18n: I18n;
  readonly port: SidePort;
  readonly tree: Workspace | null;
  readonly kept: KeptHistory;
  readonly current: string | null;
  readonly reread: RefObject<Reread | null>;
  readonly onKeep: (history: KeptHistory) => void;
  readonly onPick: (picked: PickedFile) => void;
}) {
  const [logs, setLogs] = useState(kept.logs);
  const [open, setOpen] = useState(kept.open);
  const [views, setViews] = useState(kept.views);
  const [closed, setClosed] = useState(kept.closed);
  const [chosen, setChosen] = useState(kept.repo);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [more, setMore] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [readAt, setReadAt] = useState(Date.now);
  const box = useRef<HTMLDivElement>(null);
  const top = useRef(kept.top);
  const names = useMemo(
    () => (tree?.repos ?? []).filter(({ problem: why }) => why === null).map(({ name }) => name),
    [tree],
  );
  const repo = chosen !== null && names.includes(chosen) ? chosen : (names[0] ?? null);
  const latest = useRef({ port, repo, logs });
  latest.current = { port, repo, logs };
  const read = useCallback(async (): Promise<boolean> => {
    const { port: asked, repo: about } = latest.current;
    if (about === null) {
      return true;
    }
    try {
      const [first] = await Promise.all([asked.commits(about, 0), loadIcons()]);
      setLogs((last) => {
        const next = joined(last.get(about), first);
        return next === last.get(about) ? last : new Map(last).set(about, next);
      });
      setReadAt(Date.now());
      setProblem(null);
      return true;
    } catch (error) {
      if (latest.current.repo === about) {
        setProblem(problemText(i18n, error));
      }
      return false;
    }
  }, [i18n]);
  useEffect(() => {
    reread.current = read;
    return () => {
      reread.current = null;
    };
  }, [read, reread]);
  useEffect(() => {
    if (repo !== null) {
      void read();
    }
  }, [repo, read]);
  useEffect(
    () => onKeep({ repo: chosen, logs, open, views, closed, top: top.current }),
    [onKeep, chosen, logs, open, views, closed],
  );
  useLayoutEffect(() => {
    if (box.current !== null) {
      box.current.scrollTop = top.current;
    }
  }, []);
  const log = repo === null ? undefined : logs.get(repo);
  const next = useCallback((): void => {
    const { port: asked, repo: about, logs: known } = latest.current;
    const old = about === null ? undefined : known.get(about);
    if (about === null || old === undefined || !old.more) {
      return;
    }
    setMore(true);
    setStuck(false);
    asked
      .commits(about, old.commits.length)
      .then(
        (page) =>
          setLogs((last) => {
            const now = last.get(about);
            const hashes = new Set(now?.commits.map(({ hash }) => hash));
            return now === undefined
              ? last
              : new Map(last).set(about, {
                  ...now,
                  commits: [...now.commits, ...page.commits.filter(({ hash }) => !hashes.has(hash))],
                  more: page.more,
                });
          }),
        (error: unknown) => {
          setProblem(problemText(i18n, error));
          setStuck(true);
        },
      )
      .finally(() => setMore(false));
  }, [i18n]);
  useEffect(() => {
    const element = box.current;
    if (element !== null && log?.more === true && !more && !stuck && isNearEnd(element)) {
      next();
    }
  }, [log, more, stuck, next]);
  const onCommit = (hash: string): void => {
    setOpen((last) => folded(last, hash));
    if (repo !== null && !views.has(hash) && !open.has(hash)) {
      port.commit(repo, hash).then(
        (view) => setViews((last) => new Map([...last, [hash, view] as const].slice(-KEPT_VIEWS))),
        (error: unknown) => {
          setProblem(problemText(i18n, error));
          setOpen((last) => new Set([...last].filter((other) => other !== hash)));
        },
      );
    }
  };
  const onFold = useCallback((key: string) => setClosed((last) => folded(last, key)), []);
  const starting = tree === null || (repo !== null && log === undefined && problem === null);
  const slow = useLater(starting);
  const slowMore = useLater(more);
  const [first] = tree?.repos ?? [];
  const none =
    tree === null || repo !== null
      ? null
      : first?.problem == null
        ? emptyText(i18n, tree)
        : problemLine(problemText(i18n, { code: "internal", detail: first.problem }));
  return (
    <>
      <div className="xp-bar">
        {names.length > 1 && repo !== null ? (
          <SelectBox
            size="sm"
            className="git-repo"
            label={i18n.t("chat.history.repo")}
            options={names.map((name) => ({
              value: name,
              label: shownPath(name === "" ? (tree?.folder ?? "") : name),
            }))}
            value={repo}
            onChange={(name) => {
              top.current = 0;
              box.current?.scrollTo({ top: 0 });
              setChosen(name);
              setProblem(null);
            }}
          />
        ) : null}
        <Branch name={log?.branch ?? null} />
        {log?.ahead ? (
          <span className="git-count" title={i18n.t("chat.history.ahead", { n: log.ahead })}>
            <ArrowUp className="icon-xs" aria-hidden />
            {log.ahead}
          </span>
        ) : null}
        {log?.behind ? (
          <span className="git-count" title={i18n.t("chat.history.behind", { n: log.behind })}>
            <ArrowDown className="icon-xs" aria-hidden />
            {log.behind}
          </span>
        ) : null}
      </div>
      <ProblemNote problem={problem} />
      <div
        ref={box}
        className="changes-files git-log"
        role="tabpanel"
        aria-busy={starting || undefined}
        onKeyDown={onTreeKey}
        onScroll={({ currentTarget }) => {
          top.current = currentTarget.scrollTop;
          onKeep({ repo: chosen, logs, open, views, closed, top: top.current });
          if (!more && !stuck && isNearEnd(currentTarget)) {
            next();
          }
        }}
      >
        {none !== null ? (
          <p className="changes-empty">{none}</p>
        ) : slow ? (
          <p className="dv-none" role="status">
            {i18n.t("chat.history.reading")}
          </p>
        ) : log === undefined ? null : log.commits.length === 0 ? (
          <p className="changes-empty">{i18n.t("chat.history.none")}</p>
        ) : (
          <ol>
            {log.commits.map((commit, at) => {
              const { hash, subject, author, at: when, refs, parents } = commit;
              const isOpen = open.has(hash);
              return (
                <li
                  key={hash}
                  className="git-commit"
                  data-merge={parents > 1 || undefined}
                  data-head={(at === 0 && refs.some(({ kind }) => kind === "head")) || undefined}
                >
                  <button
                    type="button"
                    className="changes-line git-line"
                    aria-expanded={isOpen}
                    title={isOpen ? undefined : `${subject}\n${author}`}
                    onClick={() => onCommit(hash)}
                  >
                    <i className="git-dot" />
                    <span className="changes-name">{subject}</span>
                    <Refs refs={refs} />
                    <time dateTime={new Date(when).toISOString()}>{agoOf(i18n, readAt, when)}</time>
                  </button>
                  {isOpen ? (
                    <CommitBody
                      i18n={i18n}
                      repo={repo ?? ""}
                      commit={commit}
                      view={views.get(hash)}
                      closed={closed}
                      picked={current}
                      onFold={onFold}
                      onPick={onPick}
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
        {log?.more !== true ? null : stuck ? (
          <button type="button" className="changes-line git-more" onClick={next}>
            {i18n.t("chat.history.more")}
          </button>
        ) : slowMore ? (
          <p className="git-more" role="status">
            <LoaderCircle className="icon-sm spin" />
          </p>
        ) : null}
      </div>
    </>
  );
});
