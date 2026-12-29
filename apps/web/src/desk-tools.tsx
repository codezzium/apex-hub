import {
  type I18n,
  MenuAt,
  type MenuItem,
  type MenuSection,
  Spinner,
  Tip,
  TitleEditor,
  useHold,
} from "@apex-hub/web-kit";
import { isWorking, RESTING, type SidebarSession, tellsDone } from "@apex-hub/web-sidebar";
import {
  Bot,
  Columns2,
  Copy,
  Keyboard,
  KeyRound,
  List,
  type LucideIcon,
  Maximize,
  Pencil,
  Pin,
  Plus,
  Rows2,
  Server,
  ShieldCheck,
  SquarePen,
  SquareSplitHorizontal,
  SquareTerminal,
  Users,
  X,
} from "lucide-react";
import { type PointerEvent, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { PANE_LEAST, type Shown, type Split, type Spot, type Tab } from "./desk";
import type { DeskActs } from "./desk-acts";
import type { DeskCarrier } from "./desk-carrier";
import type { TerminalTab } from "./terminal-page";
import { focusComposer } from "./use-desk";

export { createActs } from "./desk-acts";
export { DESK_STRINGS } from "./desk-strings";

const DRAG_PX = 6;
const WORK_SIGN_MS = 1000;
const PAGE_ICONS: Readonly<Record<Shown["kind"], LucideIcon>> = {
  session: Bot,
  new: SquarePen,
  accounts: KeyRound,
  machines: Server,
  team: Users,
  admin: ShieldCheck,
  terminal: SquareTerminal,
};

function titleOf(
  i18n: I18n,
  tab: Tab,
  row: SidebarSession | undefined,
  terminal: TerminalTab | undefined,
): string {
  if (tab.view.kind === "terminal") {
    return terminal?.title || tab.title || "Terminal";
  }
  return tab.view.kind === "session"
    ? (row?.title ?? tab.title ?? "")
    : i18n.t(tab.view.kind === "new" ? "app.new.title" : `sidebar.${tab.view.kind}`);
}

function Mark({
  i18n,
  row,
  attended,
}: {
  readonly i18n: I18n;
  readonly row: SidebarSession | undefined;
  readonly attended: ReadonlySet<string>;
}) {
  const held = useHold(row !== undefined && isWorking(row), WORK_SIGN_MS);
  if (row === undefined) {
    return null;
  }
  if (row.status === "waiting") {
    return (
      <Tip label={i18n.t("desk.waiting")}>
        <span className="dtab-dot" data-waits role="img" aria-label={i18n.t("desk.waiting")} />
      </Tip>
    );
  }
  if (isWorking(row) || row.settling === true || (held && RESTING.has(row.status))) {
    return (
      <span className="dtab-work" role="img" aria-label={i18n.t("desk.working")}>
        <Spinner size="sm" />
      </span>
    );
  }
  return tellsDone(row, attended) ? (
    <Tip label={i18n.t("desk.done")}>
      <span className="dtab-dot" role="img" aria-label={i18n.t("desk.done")} />
    </Tip>
  ) : null;
}

function startDrag(event: PointerEvent<HTMLElement>, view: Shown, carrier: DeskCarrier): void {
  const { currentTarget, clientX, clientY, pointerId } = event;
  const element = currentTarget.parentElement ?? currentTarget;
  const stop = new AbortController();
  const { signal } = stop;
  let moving = false;
  const end = (): void => {
    stop.abort();
    element.removeAttribute("data-dragged");
  };
  const cancel = (): void => {
    end();
    carrier.leave();
  };
  window.addEventListener(
    "pointermove",
    (move) => {
      if (move.pointerId !== pointerId) {
        return;
      }
      if (move.buttons === 0) {
        cancel();
        return;
      }
      if (!moving && Math.hypot(move.clientX - clientX, move.clientY - clientY) < DRAG_PX) {
        return;
      }
      moving = true;
      element.setAttribute("data-dragged", "");
      move.preventDefault();
      carrier.carry(view, move.clientX, move.clientY);
    },
    { signal },
  );
  window.addEventListener(
    "pointerup",
    () => {
      end();
      if (moving) {
        window.addEventListener(
          "click",
          (click) => {
            click.preventDefault();
            click.stopPropagation();
          },
          { capture: true, once: true, signal: AbortSignal.timeout(50) },
        );
        carrier.drop();
      }
    },
    { signal },
  );
  for (const name of ["pointercancel", "blur"] as const) {
    window.addEventListener(name, cancel, { signal });
  }
  window.addEventListener(
    "keydown",
    (key) => {
      if (key.key === "Escape" && moving) {
        key.preventDefault();
        key.stopImmediatePropagation();
        cancel();
      }
    },
    { signal, capture: true },
  );
}

export function TabBar({
  i18n,
  groupId,
  tabs,
  current,
  active,
  rows,
  terminals,
  attended,
  carrier,
  others,
  acts,
}: {
  readonly i18n: I18n;
  readonly groupId: string;
  readonly tabs: readonly Tab[];
  readonly current: string;
  readonly active: boolean;
  readonly rows: ReadonlyMap<string, SidebarSession>;
  readonly terminals: ReadonlyMap<string, TerminalTab>;
  readonly attended: ReadonlySet<string>;
  readonly carrier: DeskCarrier | null;
  readonly others: string | null;
  readonly acts: DeskActs;
}) {
  const { t } = i18n;
  const bar = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ readonly anchor: DOMRect; readonly id: string } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const known = tabs.length;
  useLayoutEffect(() => {
    if (known > 0) {
      bar.current
        ?.querySelector(`[data-tab="${CSS.escape(current)}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [current, known]);
  const pick = (id: string): void => acts.onPick(id);
  const terminalOf = ({ view }: Tab): TerminalTab | undefined =>
    view.kind === "terminal" ? terminals.get(view.id) : undefined;
  const chosenTab = tabs.find(({ id }) => id === current);
  const terminalHere = chosenTab === undefined ? undefined : terminalOf(chosenTab);
  const step = (from: number, by: number): void => {
    const next = tabs[(from + by + tabs.length) % tabs.length];
    if (next !== undefined) {
      bar.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(next.id)}"] > .dtab-a`)?.focus();
    }
  };
  const chosen = tabs.findIndex((tab) => tab.id === menu?.id);
  const sections = (tab: Tab): MenuSection[] => {
    const item = (key: string, icon: MenuItem["icon"], onSelect: () => void, disabled = false): MenuItem => ({
      key,
      label: t(`desk.${key}`),
      icon,
      onSelect,
      disabled,
    });
    const terminal = terminalOf(tab);
    const rest = tabs.filter((other) => other.id !== tab.id).map(({ id }) => id);
    const right = tabs.slice(chosen + 1).map(({ id }) => id);
    return [
      ...(terminal === undefined
        ? []
        : [
            {
              key: "terminal",
              items: [
                item("terminal.new", <Plus className="icon-sm" />, terminal.onNew),
                item("terminal.list", <List className="icon-sm" />, terminal.onList),
                ...(tab.id === current
                  ? [
                      item("terminal.copy", <Copy className="icon-sm" />, () => terminal.onWish("copy")),
                      item("terminal.keys", <Keyboard className="icon-sm" />, () => terminal.onWish("keys")),
                      item("terminal.full", <Maximize className="icon-sm" />, () => terminal.onWish("full")),
                    ]
                  : []),
              ],
            },
          ]),
      {
        key: "place",
        items: [
          ...(tab.kept ? [] : [item("keep", <Pin className="icon-sm" />, () => acts.onKeep(tab.id))]),
          ...(tab.view.kind === "session" && rows.has(tab.view.id)
            ? [item("rename", <Pencil className="icon-sm" />, () => setRenaming(tab.id))]
            : []),
          item("right", <Columns2 className="icon-sm" />, () => acts.onSplit(tab.id, "right"), known < 2),
          item("down", <Rows2 className="icon-sm" />, () => acts.onSplit(tab.id, "bottom"), known < 2),
          ...(others === null
            ? []
            : [
                item("other", <SquareSplitHorizontal className="icon-sm" />, () =>
                  acts.onPut(tab.id, { group: others, zone: "center" }),
                ),
              ]),
        ],
      },
      {
        key: "close",
        items: [
          item("close", <X className="icon-sm" />, () => acts.onClose([tab.id])),
          item("closeOthers", null, () => acts.onClose(rest), rest.length === 0),
          item("closeRight", null, () => acts.onClose(right), right.length === 0),
        ],
      },
    ];
  };
  const target = tabs[chosen];
  return (
    <div className="dtabs" data-active={active || undefined}>
      <div
        className="dtabs-row"
        role="tablist"
        aria-label={t("desk.tabs")}
        ref={bar}
        onWheel={(event) => {
          if (event.deltaX === 0 && bar.current !== null) {
            bar.current.scrollLeft += event.deltaY;
          }
        }}
      >
        {tabs.map((tab, at) => {
          const row = tab.view.kind === "session" ? rows.get(tab.view.id) : undefined;
          const title = titleOf(i18n, tab, row, terminalOf(tab));
          const on = tab.id === current;
          const Icon = PAGE_ICONS[tab.view.kind];
          return (
            <div
              key={tab.id}
              className="dtab"
              role="presentation"
              data-tab={tab.id}
              data-current={on || undefined}
              data-look={!tab.kept || undefined}
            >
              {renaming === tab.id && row !== undefined ? (
                <TitleEditor
                  className="input input-sm dtab-name"
                  value={row.title}
                  label={t("desk.name")}
                  onDone={(next) => {
                    setRenaming(null);
                    if (next !== null && next !== "" && next !== row.title) {
                      acts.onRename(row.id, next);
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="dtab-a"
                  role="tab"
                  aria-selected={on}
                  tabIndex={on ? 0 : -1}
                  onPointerDown={(event) => {
                    if (carrier !== null && event.pointerType === "mouse" && event.button === 0) {
                      startDrag(event, tab.view, carrier);
                    }
                  }}
                  onMouseDown={(event) => {
                    if (event.button === 1) {
                      event.preventDefault();
                    }
                  }}
                  onAuxClick={(event) => {
                    if (event.button === 1) {
                      event.preventDefault();
                      acts.onClose([tab.id]);
                    }
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    const { clientX, clientY } = event;
                    const byKey = clientX === 0 && clientY === 0;
                    setMenu({
                      id: tab.id,
                      anchor: byKey
                        ? event.currentTarget.getBoundingClientRect()
                        : new DOMRect(clientX, clientY, 0, 0),
                    });
                  }}
                  onClick={() => pick(tab.id)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                      event.preventDefault();
                      step(at, event.key === "ArrowRight" ? 1 : -1);
                    } else if (event.key === "Delete") {
                      event.preventDefault();
                      acts.onClose([tab.id]);
                    }
                  }}
                >
                  <Icon className="icon-sm" />
                  <span className="dtab-t">{title}</span>
                  <Mark i18n={i18n} row={row} attended={attended} />
                </button>
              )}
              <button
                type="button"
                className="dtab-x"
                aria-label={`${t("desk.close")}: ${title}`}
                tabIndex={-1}
                onClick={() => acts.onClose([tab.id])}
              >
                <X className="icon-sm" />
              </button>
            </div>
          );
        })}
      </div>
      {terminalHere === undefined ? null : (
        <Tip label={t("desk.terminal.new")}>
          <button
            type="button"
            className="btn btn-ghost btn-icon dtabs-split"
            aria-label={t("desk.terminal.new")}
            onClick={terminalHere.onNew}
          >
            <Plus className="icon-sm" />
          </button>
        </Tip>
      )}
      {known < 2 ? null : (
        <Tip label={t("desk.right")}>
          <button
            type="button"
            className="btn btn-ghost btn-icon dtabs-split"
            aria-label={t("desk.right")}
            onClick={() => acts.onSplit(current, "right")}
          >
            <Columns2 className="icon-sm" />
          </button>
        </Tip>
      )}
      {menu === null || target === undefined ? null : (
        <MenuAt
          key={`${groupId} ${menu.id}`}
          anchor={menu.anchor}
          sections={sections(target)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

const KEY_STEP = 0.03;

export function Gutter({
  i18n,
  split,
  spot,
  box,
  onShare,
}: {
  readonly i18n: I18n;
  readonly split: Split;
  readonly spot: Spot;
  readonly box: RefObject<HTMLElement | null>;
  readonly onShare: (splitId: string, ratio: number) => void;
}) {
  const across = split.dir === "row";
  const share = (ratio: number): void => {
    const room = across
      ? spot.w * (box.current?.clientWidth ?? 0)
      : spot.h * (box.current?.clientHeight ?? 0);
    const least = room === 0 ? 0 : Math.min(0.5, (across ? PANE_LEAST.w : PANE_LEAST.h) / room + 0.001);
    onShare(split.id, Math.min(1 - least, Math.max(least, ratio)));
  };
  const at = across ? spot.x + spot.w * split.ratio : spot.y + spot.h * split.ratio;
  const pct = (part: number): string => `${part * 100}%`;
  return (
    <hr
      className="desk-gutter"
      tabIndex={0}
      data-dir={split.dir}
      aria-label={i18n.t(across ? "desk.share" : "desk.share.height")}
      aria-orientation={across ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(split.ratio * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      style={
        across
          ? { left: pct(at), top: pct(spot.y), height: pct(spot.h) }
          : { top: pct(at), left: pct(spot.x), width: pct(spot.w) }
      }
      onDoubleClick={() => share(0.5)}
      onKeyDown={(event) => {
        const less = across ? "ArrowLeft" : "ArrowUp";
        const more = across ? "ArrowRight" : "ArrowDown";
        if (event.key === less || event.key === more) {
          event.preventDefault();
          share(split.ratio + (event.key === more ? KEY_STEP : -KEY_STEP));
        }
      }}
      onPointerDown={(event) => {
        if (event.button === 0) {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.dataset.moves = "";
        }
      }}
      onPointerMove={(event) => {
        const area = box.current?.getBoundingClientRect();
        if (area !== undefined && event.currentTarget.hasPointerCapture(event.pointerId)) {
          share(
            across
              ? ((event.clientX - area.left) / area.width - spot.x) / spot.w
              : ((event.clientY - area.top) / area.height - spot.y) / spot.h,
          );
        }
      }}
      onLostPointerCapture={(event) => {
        delete event.currentTarget.dataset.moves;
      }}
    />
  );
}

const FIELDS = "input, textarea, select, [contenteditable]";
const BUSY =
  '.dialog, [role="menu"]:not([data-closed]), [aria-haspopup][aria-expanded="true"], [data-dragged]';
const PAGE_SHARE = 0.9;

export function watchTyping(onTerminal: () => void): () => void {
  const onKey = (event: KeyboardEvent): void => {
    const from = event.target instanceof Element ? event.target : null;
    const { key, ctrlKey, altKey, metaKey, shiftKey } = event;
    if (event.defaultPrevented || event.isComposing || metaKey) {
      return;
    }
    if (event.code === "Backquote" && ctrlKey && !altKey && !shiftKey) {
      if (document.querySelector(BUSY) === null) {
        event.preventDefault();
        onTerminal();
      }
      return;
    }
    if (key === "PageUp" || key === "PageDown") {
      const log = from?.closest(".chat")?.querySelector<HTMLElement>(".log");
      const roomy = from instanceof HTMLTextAreaElement && from.scrollHeight <= from.clientHeight + 1;
      if (log != null && roomy && from.closest(".composer") !== null && !(ctrlKey || altKey || shiftKey)) {
        event.preventDefault();
        log.scrollBy({ top: (key === "PageDown" ? 1 : -1) * log.clientHeight * PAGE_SHARE });
      }
      return;
    }
    const written = [...key].length === 1 && key !== " ";
    const plain = !(ctrlKey || altKey) || event.getModifierState("AltGraph");
    if (written && plain && from?.matches(FIELDS) !== true && document.querySelector(BUSY) === null) {
      focusComposer();
    }
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}
