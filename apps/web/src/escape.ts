const OPEN_ABOVE = [
  ".dialog",
  ".diff-view",
  '[aria-haspopup][aria-expanded="true"]',
  '[role="menu"]:not([data-closed])',
  '[role="listbox"]:not([data-closed], .select-list)',
  "[data-dragged]",
].join(", ");
const FIELDS = "input, textarea, select, [contenteditable]";
const COMPOSING = 229;

export function watchEscape(ownFields: string, close: (from: Element | null) => boolean): () => void {
  const onKey = (event: KeyboardEvent): void => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === COMPOSING ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    const from = event.target instanceof Element ? event.target : null;
    const writesElsewhere = from?.matches(FIELDS) === true && !from.matches(ownFields);
    if (!writesElsewhere && document.querySelector(OPEN_ABOVE) === null && close(from)) {
      event.preventDefault();
    }
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}

export function watchChatEscape(leave: () => boolean): () => void {
  return watchEscape(".composer textarea", (from) => {
    const dock = from?.closest(".changes-side")?.querySelector<HTMLElement>(".changes-close");
    if (dock === null || dock === undefined) {
      return leave();
    }
    dock.click();
    return true;
  });
}
