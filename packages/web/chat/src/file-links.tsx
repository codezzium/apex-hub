import type { FileRef } from "@apex-hub/core-transcript";
import { type I18n, MenuAt, toast, toastProblem } from "@apex-hub/web-kit";
import { Copy, Download, Eye } from "lucide-react";
import { type RefObject, useEffect, useState } from "react";
import { copyText } from "./markdown";

export interface FileActions {
  view(file: FileRef): void;
  download(file: FileRef): void;
}

export const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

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

export async function copyPath(i18n: I18n, path: string): Promise<void> {
  if (await copyWords(i18n, path)) {
    toast.success(i18n.t("chat.file.copied"));
  }
}

function refOf(element: HTMLElement): FileRef | null {
  const { path, line } = element.dataset;
  return path === undefined ? null : { path, line: line === undefined ? null : Number(line) };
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

export function FileMenu({
  i18n,
  box,
  actions,
}: {
  readonly i18n: I18n;
  readonly box: RefObject<HTMLElement | null>;
  readonly actions: FileActions;
}) {
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [choose] = useState(
    () =>
      (file: FileRef, element: HTMLElement): void =>
        setChosen((last) => ({
          file,
          at: [...element.getClientRects()].at(-1) ?? element.getBoundingClientRect(),
          count: (last?.count ?? 0) + 1,
        })),
  );
  useFileClicks(box, choose);
  if (chosen === null) {
    return null;
  }
  const { file, at, count } = chosen;
  return (
    <MenuAt
      key={count}
      anchor={at}
      onClose={() => setChosen((last) => (last?.count === count ? null : last))}
      sections={[
        {
          key: "file",
          title: fileName(file.path),
          items: [
            {
              key: "view",
              label: i18n.t("chat.file.view"),
              icon: <Eye className="icon-sm" />,
              onSelect: () => actions.view(file),
            },
            {
              key: "download",
              label: i18n.t("chat.file.download"),
              icon: <Download className="icon-sm" />,
              onSelect: () => actions.download(file),
            },
            {
              key: "copy",
              label: i18n.t("chat.file.copy"),
              icon: <Copy className="icon-sm" />,
              onSelect: () => void copyPath(i18n, file.path),
            },
          ],
        },
      ]}
    />
  );
}
