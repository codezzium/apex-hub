import type { I18n } from "@apex-hub/web-kit";
import { ChevronRight, CircleAlert, CircleCheck, Copy, LoaderCircle } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Note, NoteTone } from "./status";

export function gb(i18n: I18n, bytes: number): string {
  return new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: bytes < 10 * 1024 ** 3 ? 1 : 0 }).format(
    bytes / 1024 ** 3,
  );
}

export function wholeGb(bytes: number): number {
  return Math.round(bytes / 1024 ** 3);
}

export function digits(value: string): string {
  return value.replace(/[^0-9]/g, "");
}

export function inRange(value: string, min: number, max: number): boolean {
  const n = Number(value);
  return value !== "" && Number.isInteger(n) && n >= min && n <= max;
}

export function Field({
  label,
  value,
  onChange,
  type = "text",
  autoComplete = "off",
  hint,
  bad = false,
  mono = false,
  maxLength,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly type?: string;
  readonly autoComplete?: string;
  readonly hint?: string;
  readonly bad?: boolean;
  readonly mono?: boolean;
  readonly maxLength?: number;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        className={mono ? "input mono" : "input"}
        type={type}
        value={value}
        autoComplete={autoComplete}
        spellCheck={false}
        {...(maxLength === undefined ? {} : { maxLength })}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint === undefined ? null : <small data-tone={bad ? "bad" : undefined}>{hint}</small>}
    </label>
  );
}

export function CopyBox({ i18n, text }: { readonly i18n: I18n; readonly text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="adm-copy">
      <code>{text}</code>
      <button
        type="button"
        className="btn btn-outline"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => setCopied(true));
        }}
      >
        <Copy className="icon-sm" />
        {i18n.t(copied ? "admin.copied" : "admin.copy")}
      </button>
    </div>
  );
}

export function when(i18n: I18n, at: number): string {
  return new Intl.DateTimeFormat(i18n.locale, { dateStyle: "short", timeStyle: "short" }).format(at);
}

export function counted(i18n: I18n, key: string, n: number): string {
  return i18n.t(n === 1 ? `${key}.one` : key, { n });
}

export function NoteIcon({ tone }: { readonly tone: NoteTone }) {
  if (tone === "busy") {
    return <LoaderCircle className="icon-sm spin" />;
  }
  return tone === "ok" ? (
    <CircleCheck className="icon-sm tone-ok" />
  ) : (
    <CircleAlert className={`icon-sm tone-${tone}`} />
  );
}

export function actionText(i18n: I18n, note: Note): string {
  if (note.action === null) {
    return i18n.t(note.tone === "bad" ? "admin.note.details" : "admin.note.how");
  }
  if (note.action.kind === "job") {
    return i18n.t(note.tone === "busy" ? "admin.note.watch" : "admin.note.details");
  }
  return i18n.t(note.action.kind === "update" ? "admin.host.update.start" : "admin.note.retry");
}

export function Section({
  title,
  aside,
  children,
}: {
  readonly title: string;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="adm-sec">
      <header className="adm-sec-head">
        <h2>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function RowLink({
  href,
  icon,
  name,
  badge,
  sub,
  note,
  more = 0,
  foot,
}: {
  readonly href: string;
  readonly icon: ReactNode;
  readonly name: string;
  readonly badge?: string | undefined;
  readonly sub?: string | undefined;
  readonly note?: { readonly text: string; readonly tone: NoteTone | null } | undefined;
  readonly more?: number;
  readonly foot?: string | undefined;
}) {
  return (
    <li>
      <a className="adm-row" href={href} data-noted={note === undefined ? undefined : ""}>
        <span className="adm-row-ic">{icon}</span>
        <span className="adm-row-main">
          <span className="adm-row-name">
            <span>{name}</span>
            {badge === undefined ? null : <span className="badge badge-muted">{badge}</span>}
          </span>
          {sub === undefined ? null : <span className="adm-row-sub">{sub}</span>}
        </span>
        {note === undefined ? null : (
          <span
            className="adm-row-note"
            data-tone={note.tone ?? undefined}
            role={note.tone === "busy" ? "status" : undefined}
          >
            {note.tone === "busy" ? <LoaderCircle className="icon-xs spin" /> : null}
            <span>{note.text}</span>
            {more > 0 ? <span className="adm-row-more">+{more}</span> : null}
          </span>
        )}
        <ChevronRight className="icon-sm adm-row-go" />
      </a>
      {foot === undefined ? null : <p className="adm-row-foot">{foot}</p>}
    </li>
  );
}

export function SettingRow({
  title,
  desc,
  descId,
  children,
}: {
  readonly title: string;
  readonly desc?: string | undefined;
  readonly descId?: string;
  readonly children: ReactNode;
}) {
  return (
    <li className="adm-set">
      <div>
        <p>{title}</p>
        {desc === undefined ? null : (
          <p className="muted" id={descId}>
            {desc}
          </p>
        )}
      </div>
      {children}
    </li>
  );
}

export function Gone({
  i18n,
  text,
  href,
  back,
}: {
  readonly i18n: I18n;
  readonly text: string;
  readonly href: string;
  readonly back: string;
}) {
  return (
    <div className="empty empty-sm">
      <div className="empty-head">
        <p className="empty-title">{i18n.t(text)}</p>
        <a className="btn btn-outline" href={href}>
          {i18n.t(back)}
        </a>
      </div>
    </div>
  );
}
