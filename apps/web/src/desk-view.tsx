import { type I18n, NarrowPane } from "@apex-hub/web-kit";
import type { SidebarSession } from "@apex-hub/web-sidebar";
import type { ReactNode, RefObject } from "react";
import { currentOf, type Layout, type Tab } from "./desk";
import type { DeskActs } from "./desk-acts";
import type { DeskCarrier } from "./desk-carrier";
import type { DESK_TOOLS } from "./late";
import type { TerminalTab } from "./terminal-page";

export interface DeskViewProps {
  readonly acts: DeskActs | null;
  readonly onActive: (groupId: string, pressed: boolean) => void;
  readonly onWrite: (tabId: string) => void;
  readonly i18n: I18n;
  readonly box: RefObject<HTMLDivElement | null>;
  readonly layout: Layout;
  readonly active: string;
  readonly narrow: ReadonlySet<string>;
  readonly rows: ReadonlyMap<string, SidebarSession>;
  readonly terminals: ReadonlyMap<string, TerminalTab>;
  readonly attended: ReadonlySet<string>;
  readonly tools: ReturnType<typeof DESK_TOOLS.ready>;
  readonly carrier: DeskCarrier | null;
  readonly body: (tab: Tab, groupId: string) => ReactNode;
  readonly children: ReactNode;
}

const share = (part: number): string => `${part * 100}%`;

export function DeskView(props: DeskViewProps) {
  const { i18n, box, layout, active, narrow, tools, acts, body, children } = props;
  const { panes, splits, bars } = layout;
  return (
    <div className="desk" ref={box} data-split={panes.length > 1 || undefined}>
      {panes.length === 0 ? <div className="pane-body">{children}</div> : null}
      {panes.map(({ group, spot, tabs }) => {
        const tab = currentOf(group);
        const { x, y, w, h } = spot;
        return (
          <div
            key={group.id}
            className="pane"
            role="presentation"
            data-pane={group.id}
            data-active={group.id === active || undefined}
            data-left={x > 0 || undefined}
            data-below={y > 0 || undefined}
            style={{ left: share(x), top: share(y), width: share(w), height: share(h) }}
            onPointerDownCapture={() => props.onActive(group.id, true)}
            onFocusCapture={() => props.onActive(group.id, false)}
            onInputCapture={({ target }) => {
              if (tab !== undefined && target instanceof Element && target.closest(".composer") !== null) {
                props.onWrite(tab.id);
              }
            }}
          >
            {!bars ? null : tools === null || acts === null ? (
              <div className="dtabs" />
            ) : (
              <tools.TabBar
                i18n={i18n}
                groupId={group.id}
                tabs={tabs}
                current={group.current}
                active={group.id === active}
                rows={props.rows}
                terminals={props.terminals}
                attended={props.attended}
                carrier={props.carrier}
                others={panes.find((other) => other.group.id !== group.id)?.group.id ?? null}
                acts={acts}
              />
            )}
            <NarrowPane.Provider value={narrow.has(group.id)}>
              <div className="pane-body">{tab === undefined ? null : body(tab, group.id)}</div>
            </NarrowPane.Provider>
          </div>
        );
      })}
      {tools === null || acts === null
        ? null
        : splits.map(({ split, spot }) => (
            <tools.Gutter
              key={split.id}
              i18n={i18n}
              split={split}
              spot={spot}
              box={box}
              onShare={acts.onShare}
            />
          ))}
    </div>
  );
}
