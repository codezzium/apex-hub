import type { ContextUsage } from "@apex-hub/protocol";
import { type I18n, Popover } from "@apex-hub/web-kit";
import type { ReactNode } from "react";

export type UseLevel = "ok" | "warn" | "bad";

export interface LimitWindow {
  readonly key: string;
  readonly label: string;
  readonly percent: number;
  readonly level: UseLevel;
  readonly note: string | null;
}

export interface ChatLimits {
  readonly text: string;
  readonly title: string;
  readonly level: UseLevel;
  readonly windows: readonly LimitWindow[];
}

export const levelOfShare = (percent: number): UseLevel =>
  percent >= 90 ? "bad" : percent >= 70 ? "warn" : "ok";

function Share({ percent, level }: { readonly percent: number; readonly level: UseLevel }) {
  return (
    <span className="use-bar" data-level={level} aria-hidden="true">
      <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </span>
  );
}

export function LimitsCard({ i18n, limits }: { readonly i18n: I18n; readonly limits: ChatLimits }) {
  const title = i18n.t("chat.limits.title");
  return (
    <Popover
      className="cstatus-use cstatus-open"
      panelClassName="menu use-card"
      label={title}
      side="top"
      align="end"
      panel={() => (
        <>
          <strong>{title}</strong>
          <ul>
            {limits.windows.map(({ key, label, percent, level, note }) => (
              <li key={key}>
                <span>{label}</span>
                <b data-level={level}>{i18n.t("chat.use.percent", { percent })}</b>
                <Share percent={percent} level={level} />
                {note === null ? null : <small>{note}</small>}
              </li>
            ))}
          </ul>
        </>
      )}
    >
      <span data-level={limits.level}>{limits.text}</span>
    </Popover>
  );
}

export function ContextCard({
  i18n,
  context,
  children,
}: {
  readonly i18n: I18n;
  readonly context: ContextUsage;
  readonly children: ReactNode;
}) {
  const { used, max, percent, categories } = context;
  const full = new Intl.NumberFormat(i18n.locale);
  const title = i18n.t("chat.context.title", { percent, used: full.format(used), max: full.format(max) });
  const parts = categories
    .filter(({ tokens, kind }) => tokens > 0 && kind !== "free")
    .toSorted((a, b) => b.tokens - a.tokens);
  const nameOf = (id: string, name: string): string => {
    const key = `chat.context.part.${id}`;
    return i18n.has(key) ? i18n.t(key) : name;
  };
  return (
    <Popover
      className="cstatus-ctx cstatus-open"
      panelClassName="menu use-card"
      label={title}
      side="top"
      align="end"
      panel={() => (
        <>
          <strong>{title}</strong>
          <Share percent={percent} level={levelOfShare(percent)} />
          <ul>
            {parts.map(({ id, name, tokens }) => (
              <li key={id}>
                <span>{nameOf(id, name)}</span>
                <b>{full.format(tokens)}</b>
              </li>
            ))}
          </ul>
          <small>{i18n.t("chat.context.compact")}</small>
        </>
      )}
    >
      {children}
    </Popover>
  );
}
