import type { PastConversation, PastConversations, SessionSummary } from "@apex-hub/protocol";
import { fileSize } from "@apex-hub/web-chat";
import {
  Dialog,
  folderName,
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  Radio,
  RadioGroup,
  toast,
  toastProblem,
  useLater,
} from "@apex-hub/web-kit";
import { fold, relativeTime } from "@apex-hub/web-sidebar";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import "./past-dialog.css";

export interface PastPlace {
  readonly grantId: string;
  readonly folder: string;
  readonly machine: string;
  readonly query?: string;
}

export interface PastPort {
  past(grantId: string, folder?: string): Promise<PastConversations>;
  bring(input: {
    readonly grantId: string;
    readonly folder: string;
    readonly id: string;
    readonly move?: boolean;
  }): Promise<SessionSummary>;
}

const SCOPES = ["folder", "all"] as const;
type Scope = (typeof SCOPES)[number];

const FRESH_MS = 10 * 60_000;
const PAGE_SHARE = 0.9;
const ID_CHARS = 8;

const wordsOf = ({ title, asked, folder }: PastConversation): string => fold(`${title}\n${asked}\n${folder}`);

const shortOf = (away: string, here: string): string =>
  folderName(away) === folderName(here) ? away : folderName(away);

export function matching(
  conversations: readonly PastConversation[],
  query: string,
): readonly PastConversation[] {
  const words = fold(query)
    .split(/\s+/)
    .filter((word) => word !== "");
  return words.length === 0
    ? conversations
    : conversations.filter((entry) => {
        const text = wordsOf(entry);
        return words.every(
          (word) => text.includes(word) || (word.length >= ID_CHARS && entry.id.startsWith(word)),
        );
      });
}

export function PastDialog({
  i18n,
  port,
  place,
  now,
  onOpen,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: PastPort;
  readonly place: PastPlace;
  readonly now: number;
  readonly onOpen: (sessionId: string) => void;
  readonly onClose: () => void;
}) {
  const { t } = i18n;
  const { grantId, folder, machine } = place;
  const [scope, setScope] = useState<Scope>("folder");
  const [lists, setLists] = useState<Partial<Record<Scope, PastConversations>>>({});
  const [unread, setUnread] = useState<Problem | null>(null);
  const [tries, setTries] = useState(0);
  const [query, setQuery] = useState(place.query ?? "");
  const [coming, setComing] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [fine] = useState(() => matchMedia("(pointer: fine)").matches);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const open = useRef(true);
  const list = lists[scope] ?? null;
  const loading = list === null && unread === null;
  const slow = useLater(loading, 300, 400);
  const long = useLater(coming !== null, 1500, 400);

  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  useEffect(() => {
    if (list !== null || tries < 0) {
      return undefined;
    }
    let live = true;
    port.past(grantId, scope === "folder" ? folder : undefined).then(
      (found) => (live ? setLists((known) => ({ ...known, [scope]: found })) : undefined),
      (error: unknown) => (live ? setUnread(problemText(i18n, error)) : undefined),
    );
    return () => {
      live = false;
    };
  }, [port, grantId, folder, scope, list, tries, i18n]);

  const shown = useMemo(() => matching(list?.conversations ?? [], query), [list, query]);

  const choose = (next: Scope): void => {
    setScope(next);
    setUnread(null);
    setProblem(null);
    box.current?.scrollTo({ top: 0 });
  };
  const take = (entry: PastConversation): void => {
    if (coming !== null) {
      return;
    }
    const move = entry.elsewhere !== null;
    if (entry.sessionId !== null && !move) {
      onOpen(entry.sessionId);
      return;
    }
    setComing(entry.id);
    setProblem(null);
    port.bring({ grantId, folder: entry.folder, id: entry.id, ...(move ? { move } : {}) }).then(
      ({ id, title }) => {
        if (open.current) {
          onOpen(id);
          return;
        }
        toast.success(t("app.past.ready", { title }), {
          action: { label: t("app.expired.open"), onClick: () => onOpen(id) },
        });
      },
      (error: unknown) => {
        const why = problemText(i18n, error);
        if (open.current) {
          setComing(null);
          setProblem(why);
        } else {
          toastProblem(t(move ? "app.past.stayed" : "app.past.failed"), why);
        }
      },
    );
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    const page = event.key === "PageDown" ? 1 : event.key === "PageUp" ? -1 : 0;
    if (page !== 0) {
      event.preventDefault();
      box.current?.scrollBy({ top: page * box.current.clientHeight * PAGE_SHARE });
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      box.current?.querySelector<HTMLButtonElement>(".past-row")?.focus();
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing && shown[0] !== undefined) {
      event.preventDefault();
      take(shown[0]);
    }
  };
  const onListKey = (event: KeyboardEvent<HTMLUListElement>): void => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) {
      return;
    }
    event.preventDefault();
    const rows = [...(box.current?.querySelectorAll<HTMLButtonElement>(".past-row") ?? [])];
    const next = rows.findIndex((row) => row.isSameNode(document.activeElement)) + step;
    if (next < 0) {
      search.current?.focus();
    } else {
      rows[Math.min(next, rows.length - 1)]?.focus();
    }
  };

  const empty =
    list === null || shown.length > 0
      ? null
      : list.conversations.length > 0
        ? "app.past.noMatch"
        : scope === "folder"
          ? "app.past.none"
          : "app.past.noneAtAll";

  return (
    <Dialog title={t("app.past.title")} closeLabel={t("app.close")} className="past" onClose={onClose}>
      <p className="past-about">{t("app.past.about", { machine })}</p>
      <div className="past-top">
        <input
          ref={search}
          className="input"
          type="search"
          value={query}
          placeholder={t("app.past.search")}
          aria-label={t("app.past.search")}
          spellCheck={false}
          autoComplete="off"
          enterKeyHint="search"
          {...(fine ? { "data-first-focus": "" } : {})}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKey}
        />
        <RadioGroup
          className="seg"
          aria-label={t("app.past.scope")}
          value={scope}
          onValueChange={(value) => choose(value === "all" ? "all" : "folder")}
        >
          {SCOPES.map((value) => (
            <Radio key={value} value={value} look="plain" className="seg-opt">
              {t(`app.past.scope.${value}`)}
            </Radio>
          ))}
        </RadioGroup>
      </div>
      <ProblemNote problem={problem} trying={coming !== null} />
      <div
        ref={box}
        className="past-box"
        aria-busy={loading || undefined}
        tabIndex={-1}
        {...(fine ? {} : { "data-first-focus": "" })}
      >
        {unread === null ? null : (
          <ProblemNote problem={unread}>
            <button
              type="button"
              className="btn btn-outline btn-xs past-again"
              onClick={() => {
                setUnread(null);
                setTries((count) => count + 1);
              }}
            >
              <RefreshCw className="icon-xs" />
              {t("app.new.retry")}
            </button>
          </ProblemNote>
        )}
        {slow && list === null ? (
          <p className="past-note" role="status">
            <LoaderCircle className="icon-sm spin" />
            {t("app.past.loading", { machine })}
          </p>
        ) : null}
        {empty === null ? null : (
          <div className="past-note">
            <span>{t(empty, { machine })}</span>
            {scope === "folder" ? (
              <button type="button" className="btn btn-outline btn-xs" onClick={() => choose("all")}>
                {t("app.past.lookEverywhere")}
              </button>
            ) : null}
          </div>
        )}
        <ul className="past-list" onKeyDown={onListKey}>
          {shown.map((entry) => {
            const { id, title, asked, startedIn, bytes, at, sessionId, elsewhere } = entry;
            const name = title || asked || t("app.past.untitled");
            const where = scope === "all" ? entry.folder : null;
            return (
              <li key={id}>
                <button
                  type="button"
                  className="past-row"
                  data-coming={coming === id || undefined}
                  aria-disabled={(coming !== null && coming !== id) || undefined}
                  onClick={() => take(entry)}
                >
                  <span className="past-name">{name}</span>
                  {asked === "" || asked === name ? null : <span className="past-asked">{asked}</span>}
                  <span className="past-meta">
                    {coming === id ? (
                      <span className="past-coming" role="status">
                        <LoaderCircle className="icon-xs spin" />
                        {t(elsewhere === null ? "app.past.coming" : "app.past.moving")}
                      </span>
                    ) : (
                      <>
                        {sessionId === null ? null : <span className="badge">{t("app.past.here")}</span>}
                        <time dateTime={new Date(at).toISOString()}>{relativeTime(i18n, now, at)}</time>
                        <span>{fileSize(i18n, bytes)}</span>
                        {where === null ? null : <span className="past-where mono">{where}</span>}
                        {elsewhere === null ? null : (
                          <span className="past-away" title={elsewhere}>
                            {t("app.past.elsewhere", { folder: shortOf(elsewhere, entry.folder) })}
                          </span>
                        )}
                        {startedIn === null || startedIn === elsewhere ? null : (
                          <span className="past-where">{t("app.past.startedIn", { folder: startedIn })}</span>
                        )}
                        {sessionId === null && now - at < FRESH_MS ? (
                          <span className="past-fresh">{t("app.past.fresh")}</span>
                        ) : null}
                      </>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {list === null || list.older === 0 || query !== "" ? null : (
          <p className="past-note">{t("app.past.older", { n: list.older })}</p>
        )}
        {list === null || list.lost === 0 || query !== "" ? null : (
          <p className="past-note">
            {t(`app.past.lost.${list.lost === 1 ? "one" : "other"}`, { n: list.lost })}
          </p>
        )}
      </div>
      <p className="past-foot" role="status">
        {long && coming !== null ? t("app.past.long") : null}
      </p>
    </Dialog>
  );
}
