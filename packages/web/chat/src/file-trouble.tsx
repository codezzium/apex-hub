import type { I18n } from "@apex-hub/web-kit";
import { RotateCw } from "lucide-react";

export type FileTrouble = "unplayable" | "locked" | "stopped";

export function TroubleNote({
  i18n,
  trouble,
  onAgain,
}: {
  readonly i18n: I18n;
  readonly trouble: FileTrouble;
  readonly onAgain?: () => void;
}) {
  return (
    <div className="fv-none" role="status">
      <p>{i18n.t(`chat.fileView.${trouble}`)}</p>
      {trouble === "stopped" && onAgain !== undefined ? (
        <button type="button" className="btn btn-outline" onClick={onAgain}>
          <RotateCw className="icon-sm" />
          {i18n.t("chat.fileView.again")}
        </button>
      ) : null}
    </div>
  );
}
