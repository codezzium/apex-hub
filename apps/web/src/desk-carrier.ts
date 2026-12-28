import type { RowCarrier } from "@apex-hub/web-sidebar";
import { PANE_LEAST, type Shown, type Target, type Zone } from "./desk";

const EDGE = 0.25;

export interface DeskCarrier extends RowCarrier {
  carry(view: Shown, x: number, y: number): boolean;
}

interface Hit {
  readonly target: Target;
  readonly mark: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly line: boolean;
}

const within = ({ left, right, top, bottom }: DOMRect, x: number, y: number): boolean =>
  x >= left && x < right && y >= top && y < bottom;

function onBar(bar: HTMLElement, group: string, x: number): Hit {
  const tabs = [...bar.querySelectorAll<HTMLElement>("[data-tab]")];
  const at = tabs.findIndex((tab) => {
    const { left, width } = tab.getBoundingClientRect();
    return x < left + width / 2;
  });
  const index = at < 0 ? tabs.length : at;
  const box = bar.getBoundingClientRect();
  const beside = tabs[at] ?? tabs.at(-1);
  const edge = beside?.getBoundingClientRect();
  const line = edge === undefined ? box.left : at < 0 ? edge.right : edge.left;
  return {
    target: { group, zone: "center", index },
    mark: { left: Math.max(box.left, line - 1), top: box.top, width: 2, height: box.height },
    line: true,
  };
}

function onBody(box: DOMRect, group: string, x: number, y: number): Hit {
  const across = (x - box.left) / box.width;
  const down = (y - box.top) / box.height;
  const sides: [Zone, number][] = [
    ["left", across],
    ["right", 1 - across],
    ["top", down],
    ["bottom", 1 - down],
  ];
  const [near = "center", distance = 1] = sides.toSorted((a, b) => a[1] - b[1])[0] ?? [];
  const beside = near === "left" || near === "right";
  const room = beside ? box.width / 2 >= PANE_LEAST.w : box.height / 2 >= PANE_LEAST.h;
  const zone = distance < EDGE && room ? near : "center";
  const { left, top, width, height } = box;
  const mark = {
    left: zone === "right" ? left + width / 2 : left,
    top: zone === "bottom" ? top + height / 2 : top,
    width: zone === "left" || zone === "right" ? width / 2 : width,
    height: zone === "top" || zone === "bottom" ? height / 2 : height,
  };
  return { target: { group, zone }, mark, line: false };
}

export function createCarrier(
  box: () => HTMLElement | null,
  moves: (view: Shown, target: Target) => boolean,
  put: (view: Shown, target: Target) => void,
): DeskCarrier {
  const mark = document.createElement("div");
  mark.className = "desk-drop";
  let held: { readonly view: Shown; readonly target: Target } | null = null;
  const find = (x: number, y: number): Hit | null => {
    const desk = box();
    const whole = desk?.getBoundingClientRect();
    if (desk === null || whole === undefined || !within(whole, x, y)) {
      return null;
    }
    const panes = [...desk.querySelectorAll<HTMLElement>("[data-pane]")];
    if (panes.length === 0) {
      return { target: { group: "", zone: "center" }, mark: whole, line: false };
    }
    for (const pane of panes) {
      const group = pane.dataset.pane ?? "";
      const bar = pane.querySelector<HTMLElement>(":scope > .dtabs");
      if (bar !== null && within(bar.getBoundingClientRect(), x, y)) {
        return onBar(bar, group, x);
      }
      const body = pane.querySelector(":scope > .pane-body")?.getBoundingClientRect();
      if (body !== undefined && within(body, x, y)) {
        return onBody(body, group, x, y);
      }
    }
    return null;
  };
  const leave = (): void => {
    held = null;
    mark.remove();
    delete document.documentElement.dataset.carries;
  };
  const carry = (view: Shown, x: number, y: number): boolean => {
    const hit = find(x, y);
    if (hit === null) {
      leave();
      return false;
    }
    document.documentElement.dataset.carries = "";
    if (!moves(view, hit.target)) {
      held = null;
      mark.remove();
      return true;
    }
    held = { view, target: hit.target };
    mark.toggleAttribute("data-line", hit.line);
    for (const side of ["left", "top", "width", "height"] as const) {
      mark.style[side] = `${hit.mark[side]}px`;
    }
    if (!mark.isConnected) {
      document.body.append(mark);
    }
    return true;
  };
  return {
    carry,
    over: (id, x, y) => carry({ kind: "session", id }, x, y),
    drop() {
      const done = held;
      leave();
      if (done !== null) {
        put(done.view, done.target);
      }
    },
    leave,
  };
}
