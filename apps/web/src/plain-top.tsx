import { type I18n, Tip } from "@apex-hub/web-kit";
import { PanelLeft } from "lucide-react";

export function PlainTop({
  i18n,
  title,
  onToggleSidebar,
}: {
  readonly i18n: I18n;
  readonly title: string;
  readonly onToggleSidebar?: (() => void) | undefined;
}) {
  return (
    <header className="topbar">
      {onToggleSidebar === undefined ? null : (
        <>
          <Tip label={i18n.t("app.new.menu")}>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={i18n.t("app.new.menu")}
              onClick={onToggleSidebar}
            >
              <PanelLeft className="icon" />
            </button>
          </Tip>
          <span className="topbar-sep" />
        </>
      )}
      <div className="topbar-main">
        <h1 className="topbar-title">{title}</h1>
      </div>
    </header>
  );
}
