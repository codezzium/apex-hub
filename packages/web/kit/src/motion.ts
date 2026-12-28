export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

let running: ViewTransition | null = null;
let onPicture: Promise<unknown> | null = null;

function cutShort({ target }: PointerEvent): void {
  onPicture = running !== null && target === document.documentElement ? running.finished : null;
  running?.skipTransition();
}

function passOn(event: MouseEvent): void {
  const { target, clientX, clientY, ctrlKey, metaKey, shiftKey, altKey, detail } = event;
  if (onPicture === null || target !== document.documentElement) {
    return;
  }
  const pass = (): void => {
    const under = document.elementFromPoint(clientX, clientY);
    const keys = { ctrlKey, metaKey, shiftKey, altKey };
    under?.closest<HTMLElement>("button, a, input, textarea, [tabindex]")?.focus({ preventScroll: true });
    under?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail, clientX, clientY, ...keys }),
    );
  };
  onPicture.then(pass, pass);
  onPicture = null;
  event.stopImmediatePropagation();
}

export function viewTransition(update: () => void): void {
  if (
    typeof document === "undefined" ||
    typeof document.startViewTransition !== "function" ||
    prefersReducedMotion()
  ) {
    update();
    return;
  }
  window.addEventListener("pointerdown", cutShort, true);
  window.addEventListener("click", passOn, true);
  const transition = document.startViewTransition(update);
  running = transition;
  transition.ready.catch(() => undefined);
  const over = (): void => {
    if (running === transition) {
      running = null;
    }
  };
  transition.finished.then(over, over);
}
