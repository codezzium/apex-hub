import { Popover as BasePopover } from "@base-ui/react/popover";
import { type KeyboardEvent, type ReactNode, useCallback, useRef, useState } from "react";
import { Tip } from "./tooltip";

export interface PopoverProps {
  readonly className: string;
  readonly panelClassName: string;
  readonly label: string;
  readonly title?: string;
  readonly children: ReactNode;
  readonly panel: (close: (refocus: boolean) => void) => ReactNode;
  readonly align?: "start" | "end";
  readonly side?: "top" | "bottom";
  readonly onKey?: (event: KeyboardEvent<HTMLElement>) => void;
}

const FOCUSABLE = 'button:not(:disabled), [tabindex="0"]';

export function Popover({
  className,
  panelClassName,
  label,
  title,
  children,
  panel,
  align = "start",
  side = "bottom",
  onKey,
}: PopoverProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const refocus = useRef(true);

  const close = useCallback((back: boolean) => {
    refocus.current = back;
    setOpen(false);
  }, []);

  const first = (): HTMLElement | true =>
    box.current?.querySelector<HTMLElement>('[aria-checked="true"]') ??
    box.current?.querySelector<HTMLElement>(FOCUSABLE) ??
    true;

  return (
    <BasePopover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) {
          refocus.current = true;
        }
        setOpen(next);
      }}
    >
      <Tip label={title}>
        <BasePopover.Trigger
          className={className}
          aria-label={title}
          {...(onKey === undefined ? {} : { onKeyDown: onKey })}
        >
          {children}
        </BasePopover.Trigger>
      </Tip>
      <BasePopover.Portal>
        <BasePopover.Positioner className="menu-positioner" side={side} align={align} sideOffset={6}>
          <BasePopover.Popup
            ref={box}
            className={panelClassName}
            aria-label={label}
            initialFocus={first}
            finalFocus={() => refocus.current}
            {...(onKey === undefined ? {} : { onKeyDown: onKey })}
          >
            {panel(close)}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
