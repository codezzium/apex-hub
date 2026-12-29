import type { PreviewPage, PreviewRule, PreviewScope, PreviewTrial } from "@apex-hub/protocol";
import {
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemKey,
  problemText,
  Radio,
  RadioGroup,
  Switch,
  toast,
  useLater,
  WaitIcon,
  waitSignOver,
} from "@apex-hub/web-kit";
import { Check, Copy, ExternalLink, Plus, TriangleAlert, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { copyText } from "./markdown";
import { doorOf } from "./preview-link";
import type { PreviewPort } from "./previews";
import { asRegex, firstPatterns } from "./share-patterns";

export type ShareWish =
  | { readonly scope: "page"; readonly mark: string }
  | { readonly scope: "pattern"; readonly regex: boolean; readonly patterns: readonly string[] }
  | { readonly scope: "site" };

const TRIAL_MS = 300;
const PATTERNS = 20;
const RULES = 40;
const DAYS = [7, 30, null] as const;
const LIST_KEYS: ReadonlySet<string> = new Set([
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "End",
  "Home",
]);

const isScope = (value: unknown): value is PreviewScope =>
  value === "page" || value === "pattern" || value === "site";
const shown = (rule: PreviewRule): string => (rule.folder ? `${rule.path}*` : rule.path);

function Word({ tone, children }: { readonly tone: "ok" | "warn"; readonly children: ReactNode }) {
  const Icon = tone === "ok" ? Check : TriangleAlert;
  return (
    <p className="share-word" data-tone={tone}>
      <Icon />
      <span>{children}</span>
    </p>
  );
}

function PageRules({
  i18n,
  link,
  page,
}: {
  readonly i18n: I18n;
  readonly link: string;
  readonly page: PreviewPage | null;
}) {
  if (page === null) {
    return <p>{i18n.t("chat.share.page.looking")}</p>;
  }
  if (!page.opened) {
    return (
      <>
        <p>{i18n.t("chat.share.page.unopened")}</p>
        <a className="btn btn-outline btn-xs" href={doorOf(link)} target="_blank" rel="noopener">
          <ExternalLink className="icon-sm" />
          {i18n.t("chat.share.page.open")}
        </a>
      </>
    );
  }
  const more = page.rules.length - RULES;
  return (
    <>
      <ul className="share-rules" {...(page.rules.length > 8 ? { tabIndex: 0 } : {})}>
        {page.rules.slice(0, RULES).map((rule) => (
          <li key={shown(rule)}>
            <code className="mono">{shown(rule)}</code>
            <span>{i18n.t(`chat.share.part.${rule.part}`)}</span>
          </li>
        ))}
        {more <= 0 ? null : (
          <li>{i18n.t(more === 1 ? "chat.share.more.one" : "chat.share.more.other", { n: more })}</li>
        )}
      </ul>
      <p>{i18n.t("chat.share.again")}</p>
    </>
  );
}

function TrialWord({ i18n, trial }: { readonly i18n: I18n; readonly trial: PreviewTrial | null }) {
  if (trial === null) {
    return <p className="share-word" />;
  }
  if (trial.problem !== null) {
    return <Word tone="warn">{i18n.t("chat.share.pattern.bad", { n: trial.problem.pattern + 1 })}</Word>;
  }
  if (!trial.page) {
    return <Word tone="warn">{i18n.t("chat.share.pattern.misses")}</Word>;
  }
  if (trial.asked === 1) {
    return <Word tone="ok">{i18n.t("chat.share.pattern.unopened")}</Word>;
  }
  return trial.covered === trial.asked ? (
    <Word tone="ok">{i18n.t("chat.share.pattern.all", { n: trial.asked })}</Word>
  ) : (
    <Word tone="warn">
      {i18n.t("chat.share.pattern.some", {
        covered: trial.covered,
        n: trial.asked,
        missing: trial.missing.join(", "),
      })}
    </Word>
  );
}

interface Line {
  readonly key: number;
  readonly text: string;
}

let lines = 0;
const lineOf = (text: string): Line => {
  lines += 1;
  return { key: lines, text };
};

export function ShareDialog({
  i18n,
  link,
  port,
  onClose,
}: {
  readonly i18n: I18n;
  readonly link: string;
  readonly port: PreviewPort;
  readonly onClose: () => void;
}) {
  const id = useId();
  const [scope, setScope] = useState<PreviewScope>("page");
  const [page, setPage] = useState<PreviewPage | null>(null);
  const [wanted, setWanted] = useState<readonly Line[] | null>(null);
  const [regex, setRegex] = useState(false);
  const [trial, setTrial] = useState<PreviewTrial | null>(null);
  const [days, setDays] = useState<(typeof DAYS)[number]>(7);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const waiting = page === null && problem === null;
  const late = useLater(waiting);
  const going = useRef(false);
  const { pathname, host } = new URL(link);
  const door = /-(\d+)\./.exec(host)?.[1] ?? "";
  const path = decodeURI(pathname);

  const look = useCallback(async (): Promise<void> => {
    try {
      setPage(await port.page(link));
    } catch (error) {
      setProblem(problemText(i18n, error));
    }
  }, [port, link, i18n]);
  useEffect(() => {
    void look();
    const again = (): void => {
      if (document.visibilityState === "visible") {
        void look();
      }
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [look]);

  const written =
    wanted ??
    firstPatterns(path, page?.rules ?? []).map((text, at) => ({
      key: -1 - at,
      text: regex ? asRegex(text) : text,
    }));
  const patterns = written.map(({ text }) => text.trim()).filter((text) => text !== "");
  const asked = JSON.stringify([regex, patterns, page?.mark]);
  const tried = useRef(false);
  useEffect(() => {
    if (waiting) {
      return;
    }
    let left = false;
    const wait = tried.current ? TRIAL_MS : 0;
    const timer = setTimeout(async () => {
      tried.current = true;
      const [with_, list]: [boolean, string[]] = JSON.parse(asked);
      try {
        const found = list.length === 0 ? null : await port.trial(link, with_, list);
        if (!left) {
          setTrial(found);
        }
      } catch {
        if (!left) {
          setTrial(null);
        }
      }
    }, wait);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [waiting, asked, port, link]);

  const change = (key: number, text: string): void =>
    setWanted(written.map((line) => (line.key === key ? { key, text } : line)));
  const remove = (key: number): void => setWanted(written.filter((line) => line.key !== key));
  const toggle = (next: boolean): void => {
    setRegex(next);
    setTrial(null);
    setWanted(
      wanted === null || !next ? null : wanted.map(({ key, text }) => ({ key, text: asRegex(text) })),
    );
  };
  const ready =
    scope === "site" ||
    (scope === "page"
      ? page?.opened === true
      : patterns.length > 0 && (trial === null || (trial.problem === null && trial.page)));

  const go = async (): Promise<void> => {
    if (going.current || !ready) {
      return;
    }
    going.current = true;
    setBusy(true);
    setProblem(null);
    const startedAt = performance.now();
    const wish: ShareWish =
      scope === "page"
        ? { scope, mark: page?.mark ?? "" }
        : scope === "pattern"
          ? { scope, regex, patterns }
          : { scope };
    try {
      const share = await port.share(link, wish, days);
      const copied = await copyText(share.link);
      await waitSignOver(startedAt);
      if (copied) {
        toast.success(i18n.t("chat.share.done"));
      } else {
        toast.success(i18n.t("chat.share.doneOnly"), { description: i18n.t("chat.share.fromBar") });
      }
      onClose();
    } catch (error) {
      await waitSignOver(startedAt);
      setProblem(problemText(i18n, error));
      if (problemKey(error) === "preview_changed") {
        await look();
      }
    } finally {
      going.current = false;
      setBusy(false);
    }
  };
  const keep = (event: KeyboardEvent): void => {
    if (LIST_KEYS.has(event.key)) {
      event.stopPropagation();
    }
  };

  const card = (value: PreviewScope, title: string, hint: string, more: ReactNode) => (
    <div className="share-scope" data-on={scope === value || undefined}>
      <label>
        <Radio value={value} aria-describedby={`${id}-${value}`} />
        <b>{title}</b>
        <span className="share-hint" id={`${id}-${value}`}>
          {hint}
        </span>
      </label>
      {scope === value ? <div className="share-more">{more}</div> : null}
    </div>
  );

  if (waiting && !late) {
    return null;
  }
  return (
    <Dialog title={i18n.t("chat.share.title")} closeLabel={i18n.t("chat.share.close")} onClose={onClose}>
      <div className="share">
        <div className="share-link mono">{link}</div>
        <div id={`${id}-ask`}>{i18n.t("chat.share.ask")}</div>
        <RadioGroup
          className="share-scopes"
          aria-labelledby={`${id}-ask`}
          value={scope}
          onValueChange={(next) => {
            if (isScope(next)) {
              setScope(next);
              setProblem(null);
            }
          }}
        >
          {card(
            "page",
            i18n.t("chat.share.page"),
            i18n.t("chat.share.page.hint"),
            <PageRules i18n={i18n} link={link} page={page} />,
          )}
          {card(
            "pattern",
            i18n.t("chat.share.pattern"),
            i18n.t(regex ? "chat.share.pattern.hintRegex" : "chat.share.pattern.hint"),
            <>
              <ul className="share-patterns">
                {written.map(({ key, text }, at) => (
                  <li key={key}>
                    <input
                      className="input input-sm mono"
                      value={text}
                      maxLength={200}
                      spellCheck={false}
                      autoCapitalize="off"
                      autoComplete="off"
                      aria-label={i18n.t("chat.share.pattern.field", { n: at + 1 })}
                      aria-invalid={trial?.problem?.pattern === at || undefined}
                      onChange={(event) => change(key, event.target.value)}
                      onKeyDown={keep}
                    />
                    {written.length === 1 ? null : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label={i18n.t("chat.share.pattern.remove", { n: at + 1 })}
                        onClick={() => remove(key)}
                      >
                        <X className="icon-sm" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <div className="share-row">
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  disabled={written.length >= PATTERNS}
                  onClick={() => setWanted([...written, lineOf("")])}
                >
                  <Plus className="icon-sm" />
                  {i18n.t("chat.share.pattern.add")}
                </button>
                <label>
                  {i18n.t("chat.share.pattern.regex")}
                  <Switch size="sm" checked={regex} onChange={toggle} />
                </label>
              </div>
              <TrialWord i18n={i18n} trial={trial} />
            </>,
          )}
          {card(
            "site",
            i18n.t("chat.share.site"),
            i18n.t("chat.share.site.hint", { port: door }),
            <Word tone="warn">{i18n.t("chat.share.site.warn")}</Word>,
          )}
        </RadioGroup>
        <div className="share-row">
          <span id={`${id}-days`}>{i18n.t("chat.share.days")}</span>
          <RadioGroup
            className="seg"
            aria-labelledby={`${id}-days`}
            value={days}
            onValueChange={(next) => setDays(DAYS.find((option) => option === next) ?? null)}
          >
            {DAYS.map((option) => (
              <Radio key={option ?? "none"} value={option} look="plain" className="seg-opt">
                {i18n.t(`chat.share.days.${option ?? "none"}`)}
              </Radio>
            ))}
          </RadioGroup>
        </div>
        {problem === null ? null : <ProblemNote problem={problem} />}
        <div className="share-foot">
          <button type="button" className="btn btn-outline" onClick={onClose}>
            {i18n.t("chat.share.cancel")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!ready}
            aria-busy={busy}
            onClick={() => void go()}
          >
            <WaitIcon busy={busy} icon={Copy} />
            {i18n.t("chat.share.go")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
