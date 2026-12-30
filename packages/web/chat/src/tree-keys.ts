import type { KeyboardEvent } from "react";

const ROWS = "button.changes-line, summary.changes-line";

const depthOf = (row: Element): number =>
  Number.parseFloat(getComputedStyle(row).getPropertyValue("--depth")) || 0;

export function onTreeKey(event: KeyboardEvent<HTMLElement>): void {
  const { key, currentTarget, target } = event;
  const row = target instanceof Element ? target.closest<HTMLElement>(ROWS) : null;
  if (row === null || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return;
  }
  const rows = [...currentTarget.querySelectorAll<HTMLElement>(ROWS)].filter(
    (other) => other.offsetParent !== null,
  );
  const at = rows.indexOf(row);
  const open = row.getAttribute("aria-expanded");
  const go = (next: HTMLElement | undefined): void => {
    if (next !== undefined) {
      event.preventDefault();
      next.focus();
    }
  };
  if (key === "ArrowDown") {
    go(rows[at + 1]);
  } else if (key === "ArrowUp") {
    go(rows[at - 1]);
  } else if (key === "Home") {
    go(rows[0]);
  } else if (key === "End") {
    go(rows.at(-1));
  } else if ((key === "ArrowRight" && open === "false") || (key === "ArrowLeft" && open === "true")) {
    event.preventDefault();
    row.click();
  } else if (key === "ArrowRight" && open === "true") {
    go(rows[at + 1]);
  } else if (key === "ArrowLeft") {
    const depth = depthOf(row);
    go(rows.slice(0, at).findLast((other) => depthOf(other) < depth));
  }
}
