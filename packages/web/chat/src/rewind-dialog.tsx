import type { Rewind } from "@apex-hub/protocol";
import {
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemKey,
  problemText,
  toastProblem,
  useArrival,
  useLater,
  WaitIcon,
  waitSignOver,
} from "@apex-hub/web-kit";
import { GitBranch, Undo2 } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { shownPath } from "./patch-lines";

export interface RewindPort {
  preview(): Promise<Rewind>;
  rewind(mark: string): Promise<Rewind>;
}

const FILES_IN_SIGHT = 8;
const LONGEST_LINE = 300;

function firstLine(text: string): string {
  return (/\S.*/.exec(text)?.[0] ?? "").slice(0, LONGEST_LINE);
}

function placeOf(file: string, at: number) {
  const path = shownPath(file);
  const end = path.lastIndexOf("/") + 1;
  return end === 0 || end === path.length
    ? { at, name: path, folder: "" }
    : { at, name: path.slice(end), folder: path.slice(0, end - 1) || "/" };
}

function Preview({
  i18n,
  view,
  busy,
  onCancel,
  onGo,
  onGoAndFork,
}: {
  readonly i18n: I18n;
  readonly view: Rewind;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onGo: () => void;
  readonly onGoAndFork: (() => void) | undefined;
}) {
  const id = useId();
  const { files, more, added, removed } = view;
  const total = files.length + more;
  return (
    <>
      <div className="rewind-lead">
        <p id={`${id}-lead`}>{i18n.t("chat.rewind.lead")}</p>
        {added + removed === 0 ? null : (
          <span
            className="fold-meta change-count"
            role="img"
            aria-label={i18n.t("chat.rewind.lines", { added, removed })}
          >
            {added > 0 ? <ins>+{added}</ins> : null}
            {removed > 0 ? <del>−{removed}</del> : null}
          </span>
        )}
      </div>
      <ul
        className="code-block rewind-files"
        aria-label={i18n.t("chat.rewind.files")}
        {...(total > FILES_IN_SIGHT ? { tabIndex: 0 } : {})}
      >
        {files.map(placeOf).map(({ at, name, folder }) => (
          <li key={at}>
            {name}
            {folder === "" ? null : <span className="muted"> {folder}</span>}
          </li>
        ))}
        {more === 0 ? null : (
          <li className="muted">
            {i18n.t(more === 1 ? "chat.rewind.more.one" : "chat.rewind.more.other", { n: more })}
          </li>
        )}
      </ul>
      <p id={`${id}-limits`}>{i18n.t("chat.rewind.limits")}</p>
      <div className="dialog-acts">
        <button type="button" className="btn btn-outline" disabled={busy} onClick={onCancel}>
          {i18n.t("chat.cancel")}
        </button>
        {onGoAndFork === undefined ? null : (
          <button type="button" className="btn btn-outline" aria-disabled={busy} onClick={onGoAndFork}>
            <GitBranch className="icon-sm" />
            {i18n.t("chat.rewind.fork")}
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          aria-describedby={`${id}-lead ${id}-limits`}
          aria-disabled={busy}
          aria-busy={busy}
          onClick={onGo}
        >
          <WaitIcon busy={busy} icon={Undo2} />
          {i18n.t(total === 1 ? "chat.rewind.go.one" : "chat.rewind.go.other", { n: total })}
        </button>
      </div>
    </>
  );
}

export function RewindDialog({
  i18n,
  port,
  said,
  onClose,
  onDone,
  onFork,
}: {
  readonly i18n: I18n;
  readonly port: RewindPort;
  readonly said: string;
  readonly onClose: () => void;
  readonly onDone: (view: Rewind) => void;
  readonly onFork?: (() => void) | undefined;
}) {
  const [asked] = useState(port);
  const [view, setView] = useState<Rewind | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const going = useRef(false);
  const gone = useRef(false);
  const waiting = view === null && problem === null;
  const late = useLater(waiting);
  const box = useArrival<HTMLDivElement>(problem === null || view !== null ? "preview" : "refused", !late);
  const line = firstLine(said);

  const look = useCallback(
    (note: Problem | null): Promise<void> =>
      asked.preview().then(
        (found) => {
          const none = found.files.length + found.more === 0;
          setView(none ? null : found);
          setProblem(none ? { why: i18n.t("chat.rewind.nothing") } : note);
        },
        (error: unknown) => {
          setView(null);
          setProblem(problemText(i18n, error));
        },
      ),
    [asked, i18n],
  );
  useEffect(() => void look(null), [look]);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  const close = (): void => {
    if (!gone.current) {
      gone.current = true;
      onClose();
    }
  };

  const go = (mark: string, fork = false): void => {
    if (going.current) {
      return;
    }
    going.current = true;
    setBusy(true);
    const startedAt = performance.now();
    asked
      .rewind(mark)
      .finally(() => waitSignOver(startedAt))
      .then(
        (done) => {
          onDone(done);
          close();
          if (fork) {
            onFork?.();
          }
        },
        (error: unknown) => {
          const told = problemText(i18n, error);
          if (gone.current) {
            toastProblem(i18n.t("chat.rewind.title"), told);
          } else if (problemKey(error) === "rewind_changed") {
            void look(told).then(() => {
              going.current = false;
              setBusy(false);
              if (gone.current) {
                toastProblem(i18n.t("chat.rewind.title"), told);
              }
            });
          } else {
            setView(null);
            setProblem(told);
          }
        },
      );
  };

  if (waiting && !late) {
    return null;
  }
  return (
    <Dialog
      title={i18n.t("chat.rewind.title")}
      closeLabel={i18n.t("chat.rewind.close")}
      onClose={close}
      className="rewind"
    >
      <div className="rewind-body" ref={box} aria-busy={late ? true : undefined}>
        {line === "" ? null : <blockquote className="rewind-said">{line}</blockquote>}
        {late ? (
          <p role="status">{i18n.t("chat.rewind.looking")}</p>
        ) : (
          <>
            <ProblemNote problem={problem} />
            {view !== null ? (
              <Preview
                i18n={i18n}
                view={view}
                busy={busy}
                onCancel={close}
                onGo={() => go(view.mark)}
                onGoAndFork={onFork === undefined ? undefined : () => go(view.mark, true)}
              />
            ) : problem === null ? null : (
              <div className="dialog-acts">
                <button type="button" className="btn btn-outline" data-arrive onClick={close}>
                  {i18n.t("chat.rewind.close")}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
