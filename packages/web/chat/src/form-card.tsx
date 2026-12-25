import { type FormField, type FormValue, faultOf, formContent, formOf } from "@apex-hub/core-transcript";
import { Checkbox, type I18n, Radio, RadioGroup } from "@apex-hub/web-kit";
import { Check, ExternalLink, FormInput, X } from "lucide-react";
import { useId, useMemo } from "react";
import { type AskedProps, sendsOnKey, useHeldFocus, useSettled } from "./asked";
import { createKept, useKept } from "./kept";

interface FormDraft {
  readonly values: Readonly<Record<string, FormValue>>;
  readonly touched: ReadonlySet<string>;
  readonly sent: "accepted" | "declined" | null;
}

const EMPTY: FormDraft = { values: {}, touched: new Set(), sent: null };
const formDrafts = createKept<FormDraft>(EMPTY);

const INPUT_TYPES: Readonly<Record<string, string>> = {
  email: "email",
  uri: "url",
  date: "date",
  "date-time": "datetime-local",
};

const LONG_TEXT = 200;

function FieldInput({
  id,
  field,
  value,
  described,
  onChange,
  onLeave,
  onSend,
}: {
  readonly id: string;
  readonly field: FormField;
  readonly value: FormValue | undefined;
  readonly described: string | undefined;
  readonly onChange: (value: FormValue) => void;
  readonly onLeave: () => void;
  readonly onSend: () => void;
}) {
  const text = typeof value === "string" ? value : "";
  const shared = {
    id,
    value: text,
    onBlur: onLeave,
    "aria-required": field.required || undefined,
    "aria-describedby": described,
  };
  if (field.kind === "text" && field.format === null && (field.most === null || field.most > LONG_TEXT)) {
    return (
      <textarea
        {...shared}
        rows={1}
        className="input"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (sendsOnKey(event)) {
            event.preventDefault();
            onSend();
          }
        }}
      />
    );
  }
  return (
    <input
      {...shared}
      className="input"
      type={field.kind === "number" ? "text" : (INPUT_TYPES[field.format ?? ""] ?? "text")}
      inputMode={field.kind === "number" ? (field.whole ? "numeric" : "decimal") : undefined}
      autoComplete="off"
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onSend();
        }
      }}
    />
  );
}

function FormItem({
  i18n,
  field,
  value,
  touched,
  onChange,
  onLeave,
  onSend,
}: {
  readonly i18n: I18n;
  readonly field: FormField;
  readonly value: FormValue | undefined;
  readonly touched: boolean;
  readonly onChange: (value: FormValue) => void;
  readonly onLeave: () => void;
  readonly onSend: () => void;
}) {
  const id = useId();
  const fault = touched ? faultOf(field, value) : null;
  const about = field.about === "" || field.about === field.title ? null : field.about;
  const described = [about === null ? "" : `${id}-about`, fault === null ? "" : `${id}-fault`]
    .filter((part) => part !== "")
    .join(" ");
  const notes = (
    <>
      {about === null ? null : <small id={`${id}-about`}>{about}</small>}
      {fault === null ? null : (
        <small id={`${id}-fault`} className="form-fault" role="status">
          {i18n.t(`chat.form.fault.${fault.why}`, { n: fault.n ?? "" })}
        </small>
      )}
    </>
  );
  if (field.kind === "boolean") {
    return (
      <div className="form-item">
        <label className="ask-opt">
          <Checkbox checked={value === true} onCheckedChange={(checked) => onChange(checked === true)} />
          <span className="ask-opt-text">{field.title}</span>
        </label>
        {notes}
      </div>
    );
  }
  const name = (
    <>
      {field.title}
      {field.required ? null : <small> {i18n.t("chat.form.optional")}</small>}
    </>
  );
  if (field.kind === "text" || field.kind === "number") {
    return (
      <div className="form-item">
        <label className="form-name" htmlFor={id}>
          {name}
        </label>
        <FieldInput
          id={id}
          field={field}
          value={value}
          described={described === "" ? undefined : described}
          onChange={onChange}
          onLeave={onLeave}
          onSend={onSend}
        />
        {notes}
      </div>
    );
  }
  const picked = typeof value === "object" ? value : [];
  return (
    <fieldset className="form-item" aria-describedby={described === "" ? undefined : described}>
      <legend className="form-name">{name}</legend>
      {field.kind === "choice" ? (
        <RadioGroup
          className="form-opts"
          aria-label={field.title}
          value={typeof value === "string" ? value : null}
          onValueChange={(next) => onChange(String(next))}
        >
          {field.options.map((option) => (
            <label key={option.value} className="ask-opt">
              <Radio value={option.value} />
              <span className="ask-opt-text">{option.label}</span>
            </label>
          ))}
        </RadioGroup>
      ) : (
        <div className="form-opts">
          {field.options.map((option) => (
            <label key={option.value} className="ask-opt">
              <Checkbox
                checked={picked.includes(option.value)}
                onCheckedChange={(checked) =>
                  onChange(
                    checked === true
                      ? [...picked, option.value]
                      : picked.filter((entry) => entry !== option.value),
                  )
                }
              />
              <span className="ask-opt-text">{option.label}</span>
            </label>
          ))}
        </div>
      )}
      {notes}
    </fieldset>
  );
}

export function FormCard({ row, i18n, actions, slot, fold, asking }: AskedProps) {
  const { requestId } = row;
  const form = useMemo(() => formOf(row.input), [row.input]);
  const start = useMemo(
    () =>
      Object.fromEntries(
        form.fields.flatMap(({ name, start: value }) => (value === null ? [] : [[name, value] as const])),
      ),
    [form],
  );
  const draft = useKept(formDrafts, requestId);
  const undecided = row.outcome === null && draft.sent === null;
  const open = undecided && (actions.pending.has(requestId) || asking === "open");
  const { root, hold } = useHeldFocus(open ? "open" : "done");
  const id = useId();
  useSettled(formDrafts, requestId, row.outcome !== null);
  const server = form.server === "" ? "MCP" : form.server;
  if (open) {
    const values = { ...start, ...draft.values };
    const content = formContent(form.fields, values);
    const answer = (sent: "accepted" | "declined"): void => {
      hold();
      formDrafts.write(requestId, { ...draft, sent });
      Promise.resolve(
        actions.onAnswer(
          requestId,
          sent === "accepted",
          sent === "accepted" && !form.page && content !== null ? { form: content } : undefined,
        ),
      ).catch(() => formDrafts.write(requestId, { ...formDrafts.read(requestId), sent: null }));
    };
    const send = (): void => {
      if (content !== null) {
        answer("accepted");
        return;
      }
      formDrafts.write(requestId, { ...draft, touched: new Set(form.fields.map(({ name }) => name)) });
      const at = form.fields.findIndex((field) => faultOf(field, values[field.name]) !== null);
      root.current
        ?.querySelectorAll(".form-item")
        [at]?.querySelector<HTMLElement>("input.input, textarea, [role=radio], [role=checkbox]")
        ?.focus();
    };
    return (
      <li ref={root} className="ev ev-perm ev-card" {...slot}>
        <section className="perm asked" data-open aria-labelledby={id}>
          <h2 id={id}>
            <FormInput className="icon perm-icon" />
            {i18n.t(form.page ? "chat.form.pageTitle" : "chat.form.title", { server })}
          </h2>
          {form.message === "" ? null : <p className="form-says">{form.message}</p>}
          {form.page && form.url === null ? (
            <p className="form-says form-fault">{i18n.t("chat.form.noPage")}</p>
          ) : null}
          {form.url === null ? null : (
            <a className="form-page mono" href={form.url} target="_blank" rel="noopener noreferrer">
              {form.url} <ExternalLink className="icon-sm" aria-hidden />
            </a>
          )}
          {form.fields.map((field) => (
            <FormItem
              key={field.name}
              i18n={i18n}
              field={field}
              value={values[field.name]}
              touched={draft.touched.has(field.name)}
              onChange={(value) => {
                const kept = formDrafts.read(requestId);
                formDrafts.write(requestId, { ...kept, values: { ...kept.values, [field.name]: value } });
              }}
              onLeave={() => {
                const kept = formDrafts.read(requestId);
                if (kept.values[field.name] !== undefined && !kept.touched.has(field.name)) {
                  formDrafts.write(requestId, { ...kept, touched: new Set([...kept.touched, field.name]) });
                }
              }}
              onSend={send}
            />
          ))}
          <div className="perm-actions">
            {form.page && form.url === null ? null : (
              <button type="button" className="btn btn-primary" data-focus onClick={send}>
                <Check className="icon-sm" />
                {i18n.t(form.page ? "chat.form.opened" : "chat.ask.send")}
              </button>
            )}
            <button type="button" className="btn btn-outline" onClick={() => answer("declined")}>
              <X className="icon-sm" />
              {i18n.t("chat.form.decline")}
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
    row.outcome ?? (draft.sent === null ? "withdrawn" : draft.sent === "accepted" ? "allowed" : "denied");
  return (
    <li ref={root} className="ev ev-step ev-perm-done ev-asked" {...slot} data-outcome={outcome}>
      <details className="fold" {...fold(row.key)}>
        <summary className="fold-line" data-focus>
          <FormInput className="icon-sm perm-done-ic" />
          <b>{i18n.t(`chat.form.${outcome}`, { server })}</b>
        </summary>
        <div className="fold-body">
          <p className="form-says">{form.message}</p>
        </div>
      </details>
    </li>
  );
}
