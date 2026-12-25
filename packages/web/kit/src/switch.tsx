import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { cls } from "./cls";

export interface SwitchProps
  extends Omit<BaseSwitch.Root.Props, "checked" | "onCheckedChange" | "className"> {
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly size?: "sm" | "md";
  readonly tone?: "primary" | "success";
  readonly className?: string;
}

export function Switch({
  checked,
  onChange,
  size = "md",
  tone = "primary",
  className,
  ...rest
}: SwitchProps) {
  return (
    <BaseSwitch.Root
      {...rest}
      checked={checked}
      onCheckedChange={(next) => onChange(next)}
      className={cls(
        "switch",
        size === "sm" && "switch-sm",
        tone === "success" && "switch-success",
        className,
      )}
    />
  );
}
