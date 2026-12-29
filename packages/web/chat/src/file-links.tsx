import type { FileRef } from "@apex-hub/core-transcript";
import { type I18n, toast, toastProblem } from "@apex-hub/web-kit";
import { type ComponentType, type RefObject, useCallback, useEffect, useState } from "react";
import { copyText } from "./markdown";

export interface FileActions {
  view(file: FileRef): void;
  download(file: FileRef): void;
}

export interface FileMenuProps {
  readonly i18n: I18n;
  readonly actions: FileActions;
  readonly file: FileRef;
  readonly at: DOMRect;
  readonly onClose: () => void;
}

export async function copyWords(i18n: I18n, text: string, tell = false): Promise<boolean> {
  const done = await copyText(text);
  if (!done) {
    toastProblem(i18n.t("chat.copyFailed"), {
      why: i18n.t("chat.file.blocked"),
      next: i18n.t("chat.file.byHand"),
    });
  } else if (tell) {
    toast.success(i18n.t("chat.copied"));
  }
  return done;
}

function besideOf(element: HTMLElement, name: string): string | undefined {
  const marks = [...(element.closest(".typeset")?.querySelectorAll<HTMLElement>("[data-path]") ?? [])];
  const whole = ({ dataset }: HTMLElement): boolean => /^~?\//.test(dataset.path ?? "");
  const near = (marks.slice(0, marks.indexOf(element)).findLast(whole) ?? marks.find(whole))?.dataset.path;
  return near && near.slice(0, near.lastIndexOf("/") + 1) + name;
}

function refOf(element: HTMLElement): FileRef | null {
  const { path, line } = element.dataset;
  if (path === undefined) {
    return null;
  }
  const ref = { path, line: line === undefined ? null : Number(line) };
  const beside = path.includes("/") ? undefined : besideOf(element, path);
  return beside === undefined ? ref : { ...ref, beside };
}

const marking = (element: Element): boolean => {
  const selection = getSelection();
  return selection !== null && !selection.isCollapsed && element.contains(selection.anchorNode);
};

export function useFileClicks(
  box: RefObject<HTMLElement | null>,
  onFile: ((file: FileRef, element: HTMLElement) => void) | undefined,
): void {
  useEffect(() => {
    const element = box.current;
    if (element === null || onFile === undefined) {
      return;
    }
    const open = (event: Event): void => {
      const target = event.target instanceof Element ? event.target.closest("[data-path]") : null;
      const file = target instanceof HTMLElement && !marking(target) ? refOf(target) : null;
      if (file !== null && target instanceof HTMLElement) {
        event.preventDefault();
        event.stopPropagation();
        onFile(file, target);
      }
    };
    const onClick = (event: MouseEvent): void => {
      if (!event.ctrlKey && !event.metaKey) {
        open(event);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Enter" || event.key === " ") {
        open(event);
      }
    };
    element.addEventListener("click", onClick);
    element.addEventListener("keydown", onKey);
    return () => {
      element.removeEventListener("click", onClick);
      element.removeEventListener("keydown", onKey);
    };
  }, [box, onFile]);
}

interface Chosen {
  readonly file: FileRef;
  readonly at: DOMRect;
  readonly count: number;
}

export function FileClicks({
  box,
  menu: Menu,
  ...rest
}: Pick<FileMenuProps, "i18n" | "actions"> & {
  readonly box: RefObject<HTMLElement | null>;
  readonly menu: ComponentType<FileMenuProps> | undefined;
}) {
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const { actions } = rest;
  const choose = useCallback(
    (file: FileRef, element: HTMLElement): void => {
      if (element.dataset.view !== undefined) {
        actions.view(file);
        return;
      }
      setChosen((last) => ({
        file,
        at: [...element.getClientRects()].at(-1) ?? element.getBoundingClientRect(),
        count: (last?.count ?? 0) + 1,
      }));
    },
    [actions],
  );
  useFileClicks(box, choose);
  if (chosen === null || Menu === undefined) {
    return null;
  }
  const { file, at, count } = chosen;
  return (
    <Menu
      {...rest}
      key={count}
      file={file}
      at={at}
      onClose={() => setChosen((last) => (last?.count === count ? null : last))}
    />
  );
}
