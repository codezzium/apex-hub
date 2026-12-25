import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";
import { cls } from "./cls";

type WithClass<Props> = Omit<Props, "className"> & { readonly className?: string };

export function TooltipProvider({
  delay = 300,
  closeDelay = 0,
  timeout = 400,
  ...props
}: BaseTooltip.Provider.Props) {
  return <BaseTooltip.Provider delay={delay} closeDelay={closeDelay} timeout={timeout} {...props} />;
}

export const Tooltip = BaseTooltip.Root;

export const TooltipTrigger = BaseTooltip.Trigger;

export type TooltipContentProps = WithClass<BaseTooltip.Popup.Props> &
  Pick<BaseTooltip.Positioner.Props, "side" | "sideOffset" | "align" | "alignOffset"> & {
    readonly arrow?: boolean;
  };

export function TooltipContent({
  className,
  children,
  side = "top",
  align = "center",
  alignOffset = 0,
  arrow = false,
  sideOffset = arrow ? 8 : 6,
  ...props
}: TooltipContentProps) {
  return (
    <BaseTooltip.Portal>
      <BaseTooltip.Positioner
        className="tooltip-positioner"
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={8}
      >
        <BaseTooltip.Popup className={cls("tooltip", className)} {...props}>
          {children}
          {arrow ? <BaseTooltip.Arrow className="tooltip-arrow" /> : null}
        </BaseTooltip.Popup>
      </BaseTooltip.Positioner>
    </BaseTooltip.Portal>
  );
}

export interface TipProps {
  readonly label: ReactNode;
  readonly children: ReactElement;
  readonly side?: "top" | "bottom" | "left" | "right";
}

export function Tip({ label, children, side = "top" }: TipProps) {
  if (label === undefined || label === null || label === "") {
    return children;
  }
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} data-tip={typeof label === "string" ? label : undefined} />
      <TooltipContent side={side}>{label}</TooltipContent>
    </BaseTooltip.Root>
  );
}
