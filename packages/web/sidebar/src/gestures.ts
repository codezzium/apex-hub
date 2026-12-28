import type { ListOrder, SidebarGroup } from "./view";

const HOLD_MS = 500;
const SLACK_PX = 10;
const DRAG_PX = 6;
const EDGE_PX = 40;
const SCROLL_PX = 10;

export interface Spot {
  readonly kind: "row" | "folder";
  readonly id: string;
}

export interface Drop extends Spot {
  readonly group: string;
  readonly ids: readonly string[];
}

export interface RowCarrier {
  over(sessionId: string, x: number, y: number): boolean;
  drop(): void;
  leave(): void;
}

export interface Gestures {
  readonly onMenu: (anchor: DOMRect, spot: Spot) => void;
  readonly onDrop: (drop: Drop) => void;
  readonly carrier?: () => RowCarrier | null;
}

interface Drag {
  readonly spot: Spot;
  readonly element: HTMLElement;
  readonly x: number;
  readonly y: number;
  active: boolean;
  away: RowCarrier | null;
  target: { readonly element: HTMLElement; readonly before: boolean } | null;
}

function spotOf(target: EventTarget | null): { readonly spot: Spot; readonly element: HTMLElement } | null {
  if (!(target instanceof Element) || target.closest("input, .srow-ask, .sgroup-new") !== null) {
    return null;
  }
  const row = target.closest<HTMLElement>(".srow");
  if (row?.dataset.id !== undefined) {
    return { spot: { kind: "row", id: row.dataset.id }, element: row };
  }
  const folder = target.closest<HTMLElement>(".sgroup-head")?.closest<HTMLElement>(".sgroup[data-folder]");
  return folder?.dataset.key === undefined
    ? null
    : { spot: { kind: "folder", id: folder.dataset.key }, element: folder };
}

function beside({ spot, element }: Pick<Drag, "spot" | "element">, list: HTMLElement): HTMLElement[] {
  const inOrder = spot.kind === "folder" ? list : element.closest<HTMLElement>(".sgroup[data-sorts]");
  const selector = spot.kind === "folder" ? ".sgroup[data-folder]" : ".srow";
  return [...(inOrder?.querySelectorAll<HTMLElement>(selector) ?? [])].filter(
    (other) => other !== element && other.dataset.band === element.dataset.band,
  );
}

export function watchGestures(list: HTMLElement, gestures: Gestures): () => void {
  const stop = new AbortController();
  const { signal } = stop;
  const mark = document.createElement("div");
  mark.className = "side-drop";
  let hold: { readonly timer: ReturnType<typeof setTimeout>; readonly x: number; readonly y: number } | null =
    null;
  let opened = false;
  let swallow = false;
  let drag: Drag | null = null;
  let scrolling = 0;
  let pointer = 0;

  const release = (): void => {
    if (hold !== null) {
      clearTimeout(hold.timer);
      hold = null;
    }
  };
  const end = (): void => {
    drag?.element.removeAttribute("data-dragged");
    drag?.away?.leave();
    mark.remove();
    drag = null;
    scrolling = 0;
  };
  const place = (): void => {
    if (drag === null) {
      return;
    }
    const others = beside(drag, list);
    const next = others.find((other) => {
      const { top, height } = other.getBoundingClientRect();
      return pointer < top + height / 2;
    });
    const anchor = next ?? others.at(-1);
    if (anchor === undefined) {
      drag.target = null;
      mark.remove();
      return;
    }
    drag.target = { element: anchor, before: next !== undefined };
    const { left, width, top, bottom } = anchor.getBoundingClientRect();
    mark.style.left = `${left}px`;
    mark.style.width = `${width}px`;
    mark.style.top = `${(next === undefined ? bottom : top) - 1}px`;
    document.body.append(mark);
  };
  const carried = ({ spot }: Drag, x: number, y: number): RowCarrier | null => {
    const carrier = spot.kind === "row" ? (gestures.carrier?.() ?? null) : null;
    return carrier?.over(spot.id, x, y) === true ? carrier : null;
  };
  const scroll = (): void => {
    if (drag?.active === true && scrolling !== 0) {
      list.scrollTop += scrolling * SCROLL_PX;
      place();
      requestAnimationFrame(scroll);
    }
  };
  const drop = ({ spot, element, target }: Drag): void => {
    if (target === null) {
      return;
    }
    const name = spot.kind === "folder" ? "key" : "id";
    const holder =
      spot.kind === "folder"
        ? [...list.querySelectorAll<HTMLElement>(".sgroup[data-folder]")]
        : [...(element.closest(".sgroup")?.querySelectorAll<HTMLElement>(".srow") ?? [])];
    const ids = holder.filter((other) => other !== element).map((other) => other.dataset[name] ?? "");
    ids.splice(ids.indexOf(target.element.dataset[name] ?? "") + (target.before ? 0 : 1), 0, spot.id);
    gestures.onDrop({ ...spot, group: element.closest<HTMLElement>(".sgroup")?.dataset.key ?? "", ids });
  };

  list.addEventListener(
    "contextmenu",
    (event) => {
      const found = spotOf(event.target);
      if (found === null) {
        return;
      }
      event.preventDefault();
      if (opened) {
        return;
      }
      opened = hold !== null;
      release();
      const { clientX, clientY } = event;
      const byKey = clientX === 0 && clientY === 0;
      const box = event.target instanceof Element ? event.target.getBoundingClientRect() : new DOMRect();
      gestures.onMenu(byKey ? box : new DOMRect(clientX, clientY, 0, 0), found.spot);
    },
    { signal },
  );
  list.addEventListener(
    "pointerdown",
    (event) => {
      release();
      opened = false;
      swallow = false;
      const found = spotOf(event.target);
      if (found === null || !event.isPrimary || event.button !== 0) {
        return;
      }
      const { clientX: x, clientY: y } = event;
      if (event.pointerType === "mouse") {
        drag = { ...found, x, y, active: false, away: null, target: null };
        return;
      }
      const timer = setTimeout(() => {
        hold = null;
        opened = true;
        gestures.onMenu(new DOMRect(x, y, 0, 0), found.spot);
      }, HOLD_MS);
      hold = { timer, x, y };
    },
    { signal },
  );
  window.addEventListener(
    "pointermove",
    (event) => {
      const { clientX: x, clientY: y } = event;
      if (hold !== null && Math.hypot(x - hold.x, y - hold.y) > SLACK_PX) {
        release();
      }
      if (drag === null) {
        return;
      }
      if (event.buttons === 0) {
        end();
        return;
      }
      if (!drag.active) {
        if (Math.hypot(x - drag.x, y - drag.y) < DRAG_PX) {
          return;
        }
        drag.active = true;
        drag.element.setAttribute("data-dragged", "");
      }
      event.preventDefault();
      pointer = y;
      const before = drag.away;
      drag.away = carried(drag, x, y);
      if (drag.away !== null) {
        drag.target = null;
        scrolling = 0;
        mark.remove();
        return;
      }
      before?.leave();
      const { top, bottom } = list.getBoundingClientRect();
      const still = scrolling === 0;
      scrolling = y < top + EDGE_PX ? -1 : y > bottom - EDGE_PX ? 1 : 0;
      if (still && scrolling !== 0) {
        requestAnimationFrame(scroll);
      }
      place();
    },
    { signal },
  );
  window.addEventListener(
    "pointerup",
    () => {
      release();
      if (drag?.active === true) {
        swallow = true;
        const done = drag;
        done.away?.drop();
        end();
        drop(done);
      }
      drag = null;
    },
    { signal },
  );
  for (const [target, name] of [
    [window, "pointercancel"],
    [window, "blur"],
  ] as const) {
    target.addEventListener(
      name,
      () => {
        release();
        end();
      },
      { signal },
    );
  }
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && drag?.active === true) {
        event.preventDefault();
        event.stopImmediatePropagation();
        end();
        swallow = true;
      }
    },
    { signal, capture: true },
  );
  list.addEventListener("dragstart", (event) => event.preventDefault(), { signal });
  list.addEventListener(
    "touchend",
    (event) => {
      if (opened) {
        event.preventDefault();
      }
    },
    { signal },
  );
  list.addEventListener(
    "click",
    (event) => {
      if (swallow || (opened && event.detail !== 0)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      swallow = false;
      opened = false;
    },
    { signal, capture: true },
  );
  return () => {
    release();
    end();
    stop.abort();
  };
}

function merged(
  before: readonly string[],
  now: readonly string[],
  alive: ReadonlySet<string>,
): readonly string[] {
  const result = [...now];
  const seen = new Set(now);
  let at = 0;
  for (const id of before) {
    if (seen.has(id)) {
      at = result.indexOf(id) + 1;
    } else if (alive.has(id)) {
      result.splice(at, 0, id);
      seen.add(id);
      at += 1;
    }
  }
  return result;
}

export function orderAfter(
  order: ListOrder,
  byHand: boolean,
  groups: readonly SidebarGroup[],
  known: { readonly ids: ReadonlySet<string>; readonly folders: ReadonlySet<string> },
  drop: Drop,
): ListOrder {
  const rows: Record<string, readonly string[]> = {};
  for (const [key, ids] of Object.entries(order.rows)) {
    const left = ids.filter((id) => known.ids.has(id));
    if (left.length > 0) {
      rows[key] = left;
    }
  }
  if (!byHand) {
    for (const { key, sessions } of groups) {
      rows[key] = merged(
        rows[key] ?? [],
        sessions.map(({ id }) => id),
        known.ids,
      );
    }
  }
  const folders = groups.filter(({ kind }) => kind === "folder").map(({ key }) => key);
  const kept = byHand ? order.groups : merged(order.groups, folders, known.folders);
  if (drop.kind === "row") {
    rows[drop.group] = merged(rows[drop.group] ?? [], drop.ids, known.ids);
    return { groups: kept, rows };
  }
  return { groups: merged(kept, drop.ids, known.folders), rows };
}
