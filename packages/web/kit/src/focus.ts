const PANE = "[data-pane]";

export function focusGently(element: HTMLElement | null | undefined): void {
  if (element == null) {
    return;
  }
  const home = element.closest(PANE);
  const other = document.activeElement?.closest(PANE) ?? null;
  if (home === null || other === null || other === home) {
    element.focus({ preventScroll: true });
  }
}
