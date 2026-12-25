import { LoaderCircle, type LucideIcon } from "lucide-react";
import { useLater } from "./later";

export function WaitIcon({
  busy,
  icon: Icon,
  small = false,
}: {
  readonly busy: boolean;
  readonly icon: LucideIcon;
  readonly small?: boolean;
}) {
  const size = small ? "icon-xs" : "icon-sm";
  return useLater(busy) ? <LoaderCircle className={`${size} spin`} /> : <Icon className={size} />;
}
