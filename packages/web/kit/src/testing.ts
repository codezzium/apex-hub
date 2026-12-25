import { act } from "react";

const PAUSE_MS = 30;

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

export async function settleKit(work: () => void = () => undefined): Promise<void> {
  await act(async () => {
    work();
    await pause();
  });
}

export function pickFiles(input: Element | null | undefined, files: readonly File[]): void {
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("no file input");
  }
  Object.defineProperty(input, "files", { configurable: true, value: files });
  act(() => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

export function pasteInto(target: Element | null | undefined, files: readonly File[], text = ""): boolean {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files, getData: (type: string) => (type === "text/plain" ? text : "") },
  });
  act(() => {
    target?.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

export interface DragOptions {
  readonly files?: readonly File[];
  readonly folders?: number;
  readonly types?: readonly string[];
}

export function dragOver(
  type: "dragover" | "dragleave" | "drop",
  target: Element | null | undefined,
  { files = [], folders = 0, types = ["Files"] }: DragOptions = {},
): { readonly prevented: boolean; readonly dropEffect: string } {
  const item = (file: File | null) => ({
    kind: "file",
    getAsFile: () => file,
    webkitGetAsEntry: () => ({ isDirectory: file === null }),
  });
  const dataTransfer = {
    types,
    files,
    dropEffect: "copy",
    items: [...files.map(item), ...Array.from({ length: folders }, () => item(null))],
  };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  act(() => {
    target?.dispatchEvent(event);
  });
  return { prevented: event.defaultPrevented, dropEffect: dataTransfer.dropEffect };
}

export async function openSelect(trigger: Element | null | undefined): Promise<HTMLElement[]> {
  if (!(trigger instanceof HTMLElement)) {
    throw new Error("no select trigger");
  }
  await settleKit(() => trigger.click());
  return [...document.body.querySelectorAll<HTMLElement>(".select-item")];
}

export async function pickOption(trigger: Element | null | undefined, label: string): Promise<string[]> {
  const items = await openSelect(trigger);
  const shown = items.map(
    (item) => item.querySelector(".select-main")?.textContent ?? item.textContent ?? "",
  );
  const wanted = items.find(
    (item) => (item.querySelector(".select-main")?.textContent ?? item.textContent) === label,
  );
  if (wanted === undefined) {
    throw new Error(`no option "${label}" in ${JSON.stringify(shown)}`);
  }
  await settleKit(() => wanted.click());
  return shown;
}

export function selectedLabel(trigger: Element | null | undefined): string {
  return trigger?.querySelector(".select-value")?.textContent ?? "";
}

const DESKTOP = 1024;
export const PHONE = 390;

export function widthOf(width: number = DESKTOP): void {
  const browser: { setViewport(size: { readonly width: number }): void } = Reflect.get(window, "happyDOM");
  act(() => {
    for (const next of [window.innerWidth - 1, width]) {
      browser.setViewport({ width: next });
    }
  });
}
