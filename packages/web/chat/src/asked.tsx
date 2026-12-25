import type { Question, QuestionOption, Row } from "@apex-hub/core-transcript";
import { ANSWER_LIMITS, type PlanMode } from "@apex-hub/protocol";
import { Checkbox, type I18n, Radio, RadioGroup, Tip } from "@apex-hub/web-kit";
import { Check, Hand, MessageCircleQuestionMark, NotebookPen, NotebookText, Pencil, X } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { answersTo, isLongPlan, isTooLong, NO_PICK, type QuestionPick, type QuestionPicks } from "./answers";
import { createKept, type Kept, useKept } from "./kept";
import { Markdown } from "./markdown";
import type { Asking, FoldProps, RowActions } from "./rows";

interface QuestionDraft {
  readonly picks: QuestionPicks;
  readonly sent: "answered" | "skipped" | null;
}

interface PlanDraft {
  readonly fixing: boolean;
  readonly text: string;
  readonly whole: boolean;
  readonly sent: "approved" | "changes" | null;
  readonly mode?: PlanMode;
}

const questionDrafts = createKept<QuestionDraft>({ picks: new Map(), sent: null });
const planDrafts = createKept<PlanDraft>({ fixing: false, text: "", whole: false, sent: null });

export interface AskedProps {
  readonly row: Extract<Row, { type: "permission" }>;
  readonly i18n: I18n;
  readonly actions: RowActions;
  readonly slot: Readonly<Record<string, unknown>>;
  readonly fold: (key: string, unasked?: boolean) => FoldProps;
  readonly asking: Asking | undefined;
}

export function useHeldFocus(phase: string) {
  const root = useRef<HTMLLIElement>(null);
  const held = useRef(false);
  const shown = useRef(phase);
  useLayoutEffect(() => {
    if (shown.current === phase) {
      return;
    }
    shown.current = phase;
    if (held.current) {
      held.current = false;
      root.current?.querySelector<HTMLElement>("[data-focus]")?.focus({ preventScroll: true });
    }
  }, [phase]);
  return {
    root,
    hold: (always = false): void => {
      held.current = always || root.current?.contains(document.activeElement) === true;
    },
  };
}

export function useSettled<T>(store: Kept<T>, requestId: string, decided: boolean): void {
  useEffect(() => {
    if (decided) {
      store.forget(requestId);
    }
  }, [store, requestId, decided]);
}

export const sendsOnKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean =>
  event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing;

function stepBox(event: KeyboardEvent<HTMLElement>): void {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (step === 0) {
    return;
  }
  event.preventDefault();
  const boxes = [
    ...(event.currentTarget.closest("fieldset")?.querySelectorAll<HTMLElement>('[role="checkbox"]') ?? []),
  ];
  const at = boxes.indexOf(event.currentTarget);
  boxes[(at + step + boxes.length) % boxes.length]?.focus();
}

const OWN = -1;

function LongNote({ i18n, limit }: { readonly i18n: I18n; readonly limit: number }) {
  return (
    <p className="ask-long" role="status">
      {i18n.t("chat.ask.tooLong", { limit: new Intl.NumberFormat(i18n.locale).format(limit) })}
    </p>
  );
}

const aboutOf = (option: QuestionOption | undefined): string =>
  option === undefined || option.description === option.label ? "" : option.description;

function QuestionField({
  i18n,
  question,
  pick,
  onPick,
  onSend,
  first,
}: {
  readonly i18n: I18n;
  readonly question: Question;
  readonly pick: QuestionPick;
  readonly onPick: (next: QuestionPick) => void;
  readonly onSend: () => void;
  readonly first: boolean;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const { multiSelect: many, options } = question;
  const names = {
    "aria-labelledby": `${id}-q`,
    ...(many ? { "aria-describedby": `${id}-many` } : {}),
  };
  const toField = (event: MouseEvent<HTMLElement>): void => {
    if (event.detail > 0) {
      field.current?.focus();
    }
  };
  const texts = options.map((option, index) => (
    <span key={option.label} className="ask-opt-text">
      <span className="ask-opt-name" id={`${id}-${index}`}>
        {option.label}
      </span>
      {aboutOf(option) === "" ? null : <small id={`${id}-${index}-about`}>{aboutOf(option)}</small>}
    </span>
  ));
  const named = (index: number) => ({
    "aria-labelledby": `${id}-${index}`,
    ...(aboutOf(options[index]) === "" ? {} : { "aria-describedby": `${id}-${index}-about` }),
  });
  const ownName = i18n.t("chat.ask.own");
  const marked = options.findIndex((option) => option.label === pick.labels[0]);
  return (
    <div className="ask-q" data-first={first || undefined}>
      <p className="ask-head">
        {question.header === "" ? null : <span className="badge badge-muted">{question.header}</span>}
        <span className="ask-text" id={`${id}-q`}>
          {question.question}
        </span>
        {many ? (
          <small className="ask-many" id={`${id}-many`}>
            {i18n.t("chat.ask.many")}
          </small>
        ) : null}
      </p>
      <div className="ask-opts">
        {many ? (
          <fieldset className="ask-group" {...names}>
            {options.map((option, index) => (
              <label key={option.label} className="ask-opt">
                <Checkbox
                  {...named(index)}
                  checked={pick.labels.includes(option.label)}
                  onKeyDown={stepBox}
                  onCheckedChange={(checked) =>
                    onPick({
                      ...pick,
                      labels: checked
                        ? [...pick.labels, option.label]
                        : pick.labels.filter((label) => label !== option.label),
                    })
                  }
                />
                {texts[index]}
              </label>
            ))}
            <Checkbox
              className="ask-own"
              aria-label={ownName}
              checked={pick.own}
              onKeyDown={stepBox}
              onClick={toField}
              onCheckedChange={(own) => onPick({ ...pick, own })}
            />
          </fieldset>
        ) : (
          <RadioGroup
            className="ask-group"
            {...names}
            value={pick.own ? OWN : marked < 0 ? null : marked}
            onValueChange={(value) => {
              const option = options.find((_, index) => index === value);
              onPick(
                option === undefined
                  ? { ...pick, own: true }
                  : { ...pick, own: false, labels: [option.label] },
              );
            }}
          >
            {options.map((option, index) => (
              <label key={option.label} className="ask-opt">
                <Radio {...named(index)} value={index} />
                {texts[index]}
              </label>
            ))}
            <Radio className="ask-own" aria-label={ownName} value={OWN} onClick={toField} />
          </RadioGroup>
        )}
        <textarea
          ref={field}
          rows={1}
          className="input ask-field"
          aria-label={`${ownName}: ${question.question}`}
          placeholder={ownName}
          value={pick.text}
          onChange={(event) => {
            const text = event.target.value;
            onPick({ ...pick, text, own: pick.own || text.trim() !== "" });
          }}
          onKeyDown={(event) => {
            if (sendsOnKey(event)) {
              event.preventDefault();
              onSend();
            }
          }}
        />
      </div>
    </div>
  );
}

export function QuestionCard({
  row,
  questions,
  i18n,
  actions,
  slot,
  fold,
  asking,
}: AskedProps & { readonly questions: readonly Question[] }) {
  const { requestId } = row;
  const draft = useKept(questionDrafts, requestId);
  const undecided = row.outcome === null && draft.sent === null;
  const open = undecided && (actions.pending.has(requestId) || asking === "open");
  const { root, hold } = useHeldFocus(open ? "open" : "done");
  const id = useId();
  useSettled(questionDrafts, requestId, row.outcome !== null);
  if (open) {
    const answers = answersTo(questions, draft.picks);
    const left = questions.filter((question) => answersTo([question], draft.picks) === null).length;
    const mark = (sent: QuestionDraft["sent"]): void => {
      hold();
      questionDrafts.write(requestId, { ...draft, sent });
    };
    const send = (sent: "answered" | "skipped"): void => {
      mark(sent);
      Promise.resolve(
        sent === "answered" && answers !== null
          ? actions.onAnswer(requestId, true, { answers })
          : actions.onAnswer(requestId, false),
      ).catch(() => mark(null));
    };
    const sendAnswers = (): void => {
      if (answers !== null) {
        send("answered");
      }
    };
    return (
      <li ref={root} className="ev ev-perm ev-card" {...slot}>
        <section className="perm asked" data-open aria-labelledby={id}>
          <h2 id={id}>
            <MessageCircleQuestionMark className="icon perm-icon" />
            {row.agent === null
              ? i18n.t("chat.ask.title")
              : i18n.t("chat.ask.agentTitle", {
                  agent: row.agent === "" ? i18n.t("chat.agent.kind") : row.agent,
                })}
          </h2>
          {questions.map((question, index) => (
            <QuestionField
              key={question.question}
              i18n={i18n}
              question={question}
              first={index === 0}
              pick={draft.picks.get(question.question) ?? NO_PICK}
              onPick={(next) => {
                const kept = questionDrafts.read(requestId);
                questionDrafts.write(requestId, {
                  ...kept,
                  picks: new Map(kept.picks).set(question.question, next),
                });
              }}
              onSend={sendAnswers}
            />
          ))}
          {isTooLong(questions, draft.picks) ? (
            <LongNote i18n={i18n} limit={ANSWER_LIMITS.chars} />
          ) : left > 0 && left < questions.length ? (
            <p className="ask-left" role="status">
              {i18n.t(left === 1 ? "chat.ask.left.one" : "chat.ask.left.other", { n: left })}
            </p>
          ) : null}
          <div className="perm-actions">
            <button
              type="button"
              className="btn btn-primary"
              data-focus
              disabled={answers === null}
              onClick={sendAnswers}
            >
              <Check className="icon-sm" />
              {i18n.t("chat.ask.send")}
            </button>
            <button type="button" className="btn btn-outline" onClick={() => send("skipped")}>
              <X className="icon-sm" />
              {i18n.t("chat.ask.skip")}
            </button>
          </div>
        </section>
      </li>
    );
  }
  if (undecided && asking === "unknown") {
    return null;
  }
  const outcome =
    row.outcome ?? (draft.sent === null ? "withdrawn" : draft.sent === "answered" ? "allowed" : "denied");
  const answers = row.answers ?? (draft.sent === "answered" ? answersTo(questions, draft.picks) : null);
  const said = (question: string): string | null =>
    answers !== null && Object.hasOwn(answers, question) ? (answers[question] ?? null) : null;
  const silent = i18n.t(
    outcome === "allowed"
      ? "chat.ask.noAnswer"
      : outcome === "denied"
        ? "chat.ask.skipped"
        : "chat.ask.closed",
  );
  return (
    <li ref={root} className="ev ev-step ev-perm-done ev-asked" {...slot} data-outcome={outcome}>
      <details className="fold" {...fold(row.key)}>
        <summary className="fold-line ask-done" data-focus>
          <MessageCircleQuestionMark className="icon-sm perm-done-ic" />
          <span className="ask-lines">
            {questions.map(({ question, header }) => {
              const answer = said(question);
              return (
                <span key={question} className="ask-line">
                  <b className="ask-name">{header === "" ? question : header}</b>
                  <span className={answer === null ? "ask-none" : "ask-answer"}>{answer ?? silent}</span>
                </span>
              );
            })}
          </span>
        </summary>
        <dl className="fold-body ask-full">
          {questions.map(({ question }) => (
            <div key={question}>
              <dt>{question}</dt>
              <dd>{said(question) ?? silent}</dd>
            </div>
          ))}
        </dl>
      </details>
    </li>
  );
}

function planOf(input: unknown): string {
  const plan: unknown = typeof input === "object" && input !== null ? Reflect.get(input, "plan") : null;
  return typeof plan === "string" ? plan.trim() : "";
}

export function PlanCard({ row, i18n, actions, slot, fold, asking }: AskedProps) {
  const { requestId } = row;
  const draft = useKept(planDrafts, requestId);
  const undecided = row.outcome === null && draft.sent === null;
  const open = undecided && (actions.pending.has(requestId) || asking === "open");
  const { root, hold } = useHeldFocus(open ? (draft.fixing ? "fixing" : "open") : "done");
  const id = useId();
  const plan = useMemo(() => planOf(row.input), [row.input]);
  const long = useMemo(() => isLongPlan(plan), [plan]);
  useSettled(planDrafts, requestId, row.outcome !== null);
  if (open) {
    const change = (next: Partial<PlanDraft>): void =>
      planDrafts.write(requestId, { ...planDrafts.read(requestId), ...next });
    const mark = (sent: PlanDraft["sent"]): void => {
      hold();
      change({ sent });
    };
    const text = draft.text.trim();
    const tooLong = text.length > ANSWER_LIMITS.messageChars;
    const approve = (mode?: PlanMode): void => {
      hold();
      change({ sent: "approved", ...(mode === undefined ? {} : { mode }) });
      Promise.resolve(actions.onAnswer(requestId, true, mode === undefined ? undefined : { mode })).catch(
        () => mark(null),
      );
    };
    const own: PlanMode = row.auto === true ? "auto" : "acceptEdits";
    const askChanges = (): void => {
      if (text !== "" && !tooLong) {
        mark("changes");
        Promise.resolve(actions.onAnswer(requestId, false, { message: text })).catch(() => mark(null));
      }
    };
    const fix = (fixing: boolean): void => {
      hold(true);
      change({ fixing });
    };
    return (
      <li ref={root} className="ev ev-perm ev-card" {...slot}>
        <section className="perm asked" data-open aria-labelledby={`${id}-title`}>
          <h2 id={`${id}-title`}>
            <NotebookPen className="icon perm-icon" />
            {row.agent === null
              ? i18n.t("chat.plan.title")
              : i18n.t("chat.plan.agentTitle", {
                  agent: row.agent === "" ? i18n.t("chat.agent.kind") : row.agent,
                })}
          </h2>
          {plan === "" ? null : (
            <div id={`${id}-plan`} className="plan" data-cut={(long && !draft.whole) || undefined}>
              <Markdown text={plan} />
            </div>
          )}
          {long ? (
            <button
              type="button"
              className="btn btn-ghost plan-more"
              aria-expanded={draft.whole}
              aria-controls={`${id}-plan`}
              onClick={() => change({ whole: !draft.whole })}
            >
              {i18n.t(draft.whole ? "chat.plan.less" : "chat.plan.whole")}
            </button>
          ) : null}
          {draft.fixing ? (
            <label className="field plan-fix">
              <span>{i18n.t("chat.plan.what")}</span>
              <textarea
                data-focus
                className="input"
                value={draft.text}
                onChange={(event) => change({ text: event.target.value })}
                onKeyDown={(event) => {
                  if (sendsOnKey(event)) {
                    event.preventDefault();
                    askChanges();
                  }
                }}
              />
            </label>
          ) : null}
          {draft.fixing && tooLong ? <LongNote i18n={i18n} limit={ANSWER_LIMITS.messageChars} /> : null}
          <div className="perm-actions">
            {draft.fixing ? (
              <>
                <button
                  key="send"
                  type="button"
                  className="btn btn-primary"
                  disabled={text === "" || tooLong}
                  onClick={askChanges}
                >
                  <Check className="icon-sm" />
                  {i18n.t("chat.ask.send")}
                </button>
                <button key="back" type="button" className="btn btn-outline" onClick={() => fix(false)}>
                  <X className="icon-sm" />
                  {i18n.t("chat.cancel")}
                </button>
              </>
            ) : (
              <>
                {row.agent === null ? (
                  <>
                    <Tip label={i18n.t(`chat.mode.about.${own}`)}>
                      <button
                        key="own"
                        type="button"
                        className="btn btn-primary"
                        data-focus
                        onClick={() => approve(own)}
                      >
                        <Check className="icon-sm" />
                        {i18n.t("chat.plan.own")}
                      </button>
                    </Tip>
                    <Tip label={i18n.t("chat.mode.about.default")}>
                      <button
                        key="ask"
                        type="button"
                        className="btn btn-outline"
                        onClick={() => approve("default")}
                      >
                        <Hand className="icon-sm" />
                        {i18n.t("chat.plan.ask")}
                      </button>
                    </Tip>
                  </>
                ) : (
                  <button
                    key="approve"
                    type="button"
                    className="btn btn-primary"
                    data-focus
                    onClick={() => approve()}
                  >
                    <Check className="icon-sm" />
                    {i18n.t("chat.plan.approve")}
                  </button>
                )}
                <button key="change" type="button" className="btn btn-outline" onClick={() => fix(true)}>
                  <Pencil className="icon-sm" />
                  {i18n.t("chat.plan.change")}
                </button>
              </>
            )}
          </div>
        </section>
      </li>
    );
  }
  if (undecided && asking === "unknown") {
    return null;
  }
  const outcome =
    row.outcome ?? (draft.sent === null ? "withdrawn" : draft.sent === "approved" ? "allowed" : "denied");
  const note =
    outcome === "denied" ? (row.note ?? (draft.sent === "changes" ? draft.text.trim() : null)) : null;
  const mode =
    outcome === "allowed" ? (row.mode ?? (draft.sent === "approved" ? draft.mode : undefined)) : undefined;
  const beside = mode === undefined ? note : i18n.t(`chat.mode.${mode}`);
  const label = i18n.t(
    outcome === "allowed"
      ? "chat.plan.approved"
      : outcome === "denied"
        ? "chat.plan.changes"
        : "chat.plan.closed",
  );
  return (
    <li ref={root} className="ev ev-step ev-perm-done ev-asked" {...slot} data-outcome={outcome}>
      <details className="fold" {...fold(row.key)}>
        <summary className="fold-line" data-focus>
          <NotebookText className="icon-sm perm-done-ic" />
          <b>{beside === null ? label : `${label}:`}</b>
          {beside === null ? null : <span className="plan-note">{beside}</span>}
        </summary>
        <div className="fold-body plan-read">
          {note === null ? null : <p className="plan-said">{note}</p>}
          <Markdown text={plan} />
        </div>
      </details>
    </li>
  );
}
