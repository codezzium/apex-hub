import { useEffect, useLayoutEffect, useState } from "react";

const BUSY_ELSEWHERE = '.dialog, [role="menu"]:not([data-closed]), [role="listbox"]:not([data-closed])';

export const placeOfView = (): Element =>
  document.querySelector("[data-active] > .pane-body") ??
  document.querySelector(".workspace-main") ??
  document.body;

export function useWide(element: Element, from: number): boolean {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const measure = (): void => setWide(element.clientWidth >= from);
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [element, from]);
  return wide;
}

export function useOverChat(place: Element | null | undefined, onClose: () => void): Element {
  const [home] = useState(() => place ?? placeOfView());
  useEffect(() => {
    const below = [...home.querySelectorAll<HTMLElement>(":scope > :not(.diff-view)")].filter(
      (element) => !element.inert,
    );
    for (const element of below) {
      element.toggleAttribute("inert", true);
    }
    return () => {
      for (const element of below) {
        element.toggleAttribute("inert", false);
      }
    };
  }, [home]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const typing = event.target instanceof Element && event.target.matches("input, textarea");
      const busy = [...document.querySelectorAll(BUSY_ELSEWHERE)].some((element) => element !== home);
      if (event.key === "Escape" && !typing && !busy) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [home, onClose]);
  return home;
}
