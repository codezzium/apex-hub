import type { ReactNode } from "react";

export function Workspace({
  sidebar,
  banner = null,
  closeLabel,
  onCloseSidebar,
  aside = null,
  children,
}: {
  readonly sidebar: ReactNode;
  readonly banner?: ReactNode;
  readonly closeLabel?: string;
  readonly onCloseSidebar?: () => void;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="workspace"
      data-sidebar={sidebar === null ? undefined : true}
      data-banner={banner === null ? undefined : true}
      data-aside={aside === null ? undefined : true}
    >
      {banner}
      {sidebar}
      {onCloseSidebar === undefined ? null : (
        <button type="button" className="side-scrim" aria-label={closeLabel} onClick={onCloseSidebar} />
      )}
      <main className="workspace-main">{children}</main>
      {aside}
    </div>
  );
}
