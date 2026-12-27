import { Dialog, type I18n } from "@apex-hub/web-kit";
import { Download } from "lucide-react";
import { type RefObject, useEffect, useState } from "react";

interface Shown {
  readonly name: string;
  readonly src: string;
}

export interface PictureViewProps {
  readonly i18n: I18n;
  readonly box: RefObject<HTMLElement | null>;
}

export function PictureView({ i18n, box }: PictureViewProps) {
  const [shown, setShown] = useState<Shown | null>(null);
  useEffect(() => {
    const element = box.current;
    if (element === null) {
      return;
    }
    const open = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target.closest("[data-picture]") : null;
      const src = target?.querySelector("img")?.src ?? "";
      if (target === null || src === "" || event.ctrlKey || event.metaKey) {
        return;
      }
      event.preventDefault();
      setShown({ name: target.getAttribute("data-picture") ?? "", src });
    };
    element.addEventListener("click", open);
    return () => element.removeEventListener("click", open);
  }, [box]);
  if (shown === null) {
    return null;
  }
  return (
    <Dialog
      title={shown.name}
      closeLabel={i18n.t("chat.fileView.close")}
      onClose={() => setShown(null)}
      className="picture-view"
    >
      <img src={shown.src} alt={shown.name} />
      <a className="btn btn-outline" href={shown.src} download={shown.name} data-first-focus>
        <Download className="icon-sm" />
        {i18n.t("chat.file.download")}
      </a>
    </Dialog>
  );
}
