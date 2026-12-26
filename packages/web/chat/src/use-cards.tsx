import type { ContextUsage } from "@apex-hub/protocol";
import { type I18n, Popover } from "@apex-hub/web-kit";
import type { ComponentType, ReactNode } from "react";
import type { ContextPanelProps } from "./context-panel";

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

export function Share({ percent, level }: { readonly percent: number; readonly level: UseLevel }) {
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
  folder,
  onCompact,
  Panel,
  children,
}: {
  readonly Panel: ComponentType<ContextPanelProps> | undefined;
  readonly i18n: I18n;
  readonly context: ContextUsage;
  readonly folder: string;
  readonly onCompact?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Popover
      className="cstatus-ctx cstatus-open"
      panelClassName="menu use-card ctx-card"
      label={i18n.t("chat.context", { percent: context.percent })}
      side="top"
      align="end"
      panel={(close) =>
        Panel === undefined ? (
          <Share percent={context.percent} level={levelOfShare(context.percent)} />
        ) : (
          <Panel
            i18n={i18n}
            context={context}
            folder={folder}
            onCompact={
              onCompact === undefined
                ? undefined
                : () => {
                    close(true);
                    onCompact();
                  }
            }
          />
        )
      }
    >
      {children}
    </Popover>
  );
}
