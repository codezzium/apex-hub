import type { RemovalPreview } from "@apex-hub/protocol";
import { CopyLine, Dialog, type I18n, type Problem, ProblemNote, problemText } from "@apex-hub/web-kit";
import { type ReactNode, useState } from "react";

export function Field({
  label,
  value,
  onChange,
  mono = false,
  hint,
  placeholder,
  maxLength,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly mono?: boolean;
  readonly hint?: string;
  readonly placeholder?: string;
  readonly maxLength?: number;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        className={mono ? "input mono" : "input"}
        value={value}
        autoComplete="off"
        spellCheck={false}
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(maxLength === undefined ? {} : { maxLength })}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint === undefined ? null : <small>{hint}</small>}
    </label>
  );
}

export function CopyBox({ i18n, text }: { readonly i18n: I18n; readonly text: string }) {
  return <CopyLine text={text} label={i18n.t("spaces.copy")} copiedLabel={i18n.t("spaces.copied")} />;
}

export function Note({
  tone,
  children,
}: {
  readonly tone?: "ok" | "bad" | "warn";
  readonly children: ReactNode;
}) {
  return (
    <p className="sp-note" data-tone={tone} role="status">
      {children}
    </p>
  );
}

export interface Confirming {
  readonly title: string;
  readonly body: string;
  readonly expected: string | null;
  readonly action: string;
  readonly leaves?: boolean;
  readonly run: (typed: string | undefined) => Promise<unknown>;
}

export function confirmRemoval(
  i18n: I18n,
  preview: RemovalPreview,
  name: string,
  quiet: string,
  run: (typed: string | undefined) => Promise<unknown>,
): Confirming {
  const busy = preview.busy + preview.looping;
  return {
    title: i18n.t("spaces.remove.title", { name }),
    body:
      busy > 0 ? i18n.t("spaces.remove.busy", { busy: preview.busy, looping: preview.looping, name }) : quiet,
    expected: busy > 0 ? name : null,
    action: i18n.t("spaces.confirm"),
    run,
  };
}

export function TypedConfirm({
  i18n,
  confirming,
  onDone,
  onCancel,
}: {
  readonly i18n: I18n;
  readonly confirming: Confirming;
  readonly onDone: (result: unknown) => void;
  readonly onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const expected = confirming.expected;
  return (
    <Dialog
      title={confirming.title}
      closeLabel={i18n.t("spaces.close")}
      onClose={onCancel}
      className="sp-dialog"
    >
      <form
        className="sp-confirm"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setProblem(null);
          confirming.run(expected === null ? undefined : typed).then(onDone, (error: unknown) => {
            setBusy(false);
            setProblem(problemText(i18n, error));
          });
        }}
      >
        <p>{confirming.body}</p>
        {expected === null ? null : (
          <input
            className="input mono"
            aria-label={expected}
            value={typed}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTyped(event.target.value)}
          />
        )}
        <ProblemNote problem={problem} trying={busy} />
        <div className="dialog-acts">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            {i18n.t("spaces.cancel")}
          </button>
          <button
            type="submit"
            className="btn btn-destructive"
            disabled={busy || (expected !== null && typed !== expected)}
          >
            {confirming.action}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
