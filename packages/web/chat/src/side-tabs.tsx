import type { I18n } from "@apex-hub/web-kit";
import { Files, GitCompareArrows, History, type LucideIcon } from "lucide-react";
import { type KeyboardEvent, useCallback, useState } from "react";

export const SIDE_TABS = ["files", "changes", "history"] as const;
export type SideTab = (typeof SIDE_TABS)[number];

const TAB_KEY = "apex.side.v1";
const ICONS: Readonly<Record<SideTab, LucideIcon>> = {
  files: Files,
  changes: GitCompareArrows,
  history: History,
};

function keptTab(): SideTab {
  try {
    const kept = localStorage.getItem(TAB_KEY);
    return SIDE_TABS.find((tab) => tab === kept) ?? "changes";
  } catch {
    return "changes";
  }
}

export function useSideTab(): readonly [SideTab, (tab: SideTab) => void] {
  const [tab, setTab] = useState(keptTab);
  const choose = useCallback((next: SideTab): void => {
    setTab(next);
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      return;
    }
  }, []);
  return [tab, choose];
}

export function SideTabs({
  i18n,
  tab,
  changed,
  onTab,
}: {
  readonly i18n: I18n;
  readonly tab: SideTab;
  readonly changed: number;
  readonly onTab: (tab: SideTab) => void;
}) {
  const onKey = (event: KeyboardEvent<HTMLElement>): void => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next = SIDE_TABS[(SIDE_TABS.indexOf(tab) + step + SIDE_TABS.length) % SIDE_TABS.length];
    if (step !== 0 && next !== undefined) {
      event.preventDefault();
      onTab(next);
      event.currentTarget.querySelector<HTMLElement>(`[data-side="${next}"]`)?.focus();
    }
  };
  return (
    <div className="xp-tabs" role="tablist" aria-label={i18n.t("chat.side.title")} onKeyDown={onKey}>
      {SIDE_TABS.map((one) => {
        const Icon = ICONS[one];
        return (
          <button
            key={one}
            type="button"
            role="tab"
            className="xp-tab"
            data-side={one}
            aria-selected={one === tab}
            tabIndex={one === tab ? 0 : -1}
            title={i18n.t(`chat.side.${one}`)}
            onClick={() => onTab(one)}
          >
            <Icon className="icon-sm" aria-hidden />
            <span>{i18n.t(`chat.side.${one}`)}</span>
            {one === "changes" ? (
              <i className="xp-room">
                {changed === 0 ? null : <b className="xp-count">{changed > 999 ? "999+" : changed}</b>}
              </i>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
