import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown, ChevronsUpDown, ChevronUp } from "lucide-react";
import type { ReactNode } from "react";
import { cls } from "./cls";

type WithClass<Props> = Omit<Props, "className"> & { readonly className?: string };

export const Select = BaseSelect.Root;

export type SelectTriggerProps = WithClass<BaseSelect.Trigger.Props> & {
  readonly size?: "sm" | "md" | "lg";
};

export function SelectTrigger({ className, size = "md", children, ...props }: SelectTriggerProps) {
  return (
    <BaseSelect.Trigger
      className={cls("select-trigger", size !== "md" && `select-trigger-${size}`, className)}
      {...props}
    >
      {children}
      <BaseSelect.Icon className="select-icon">
        <ChevronsUpDown aria-hidden />
      </BaseSelect.Icon>
    </BaseSelect.Trigger>
  );
}

export function SelectValue({ className, ...props }: WithClass<BaseSelect.Value.Props>) {
  return <BaseSelect.Value className={cls("select-value", className)} {...props} />;
}

export type SelectContentProps = WithClass<BaseSelect.Popup.Props> &
  Pick<BaseSelect.Positioner.Props, "side" | "sideOffset" | "align" | "alignOffset" | "alignItemWithTrigger">;

export function SelectContent({
  className,
  children,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  alignItemWithTrigger = true,
  ...props
}: SelectContentProps) {
  return (
    <BaseSelect.Portal>
      <BaseSelect.Positioner
        className="select-positioner"
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={alignItemWithTrigger}
      >
        <BaseSelect.Popup className={cls("select-popup", className)} {...props}>
          <BaseSelect.ScrollUpArrow className="select-arrow">
            <ChevronUp aria-hidden />
          </BaseSelect.ScrollUpArrow>
          <BaseSelect.List className="select-list">{children}</BaseSelect.List>
          <BaseSelect.ScrollDownArrow className="select-arrow">
            <ChevronDown aria-hidden />
          </BaseSelect.ScrollDownArrow>
        </BaseSelect.Popup>
      </BaseSelect.Positioner>
    </BaseSelect.Portal>
  );
}

export function SelectItem({ className, children, ...props }: WithClass<BaseSelect.Item.Props>) {
  return (
    <BaseSelect.Item className={cls("select-item", className)} {...props}>
      <BaseSelect.ItemText className="select-item-text">{children}</BaseSelect.ItemText>
      <BaseSelect.ItemIndicator className="select-item-mark">
        <Check aria-hidden />
      </BaseSelect.ItemIndicator>
    </BaseSelect.Item>
  );
}

export function SelectGroup({ className, ...props }: WithClass<BaseSelect.Group.Props>) {
  return <BaseSelect.Group className={cls("select-group", className)} {...props} />;
}

export function SelectLabel({ className, ...props }: WithClass<BaseSelect.GroupLabel.Props>) {
  return <BaseSelect.GroupLabel className={cls("select-label", className)} {...props} />;
}

export function SelectSeparator({ className, ...props }: WithClass<BaseSelect.Separator.Props>) {
  return <BaseSelect.Separator className={cls("select-sep", className)} {...props} />;
}

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly note?: string;
  readonly tone?: "bad" | "warn";
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
}

export interface SelectBoxProps {
  readonly options: readonly SelectOption[];
  readonly value: string | null;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly size?: "sm" | "md" | "lg";
  readonly className?: string;
  readonly id?: string;
  readonly label?: string;
  readonly labelledBy?: string;
}

export function SelectBox({
  options,
  value,
  onChange,
  placeholder,
  disabled = false,
  size = "md",
  className,
  id,
  label,
  labelledBy,
}: SelectBoxProps) {
  const items = Object.fromEntries(options.map((option) => [option.value, option.label] as const));
  return (
    <BaseSelect.Root
      items={items}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string") {
          onChange(next);
        }
      }}
    >
      <SelectTrigger
        size={size}
        className={cls("select-box", className)}
        {...(id === undefined ? {} : { id })}
        {...(label === undefined ? {} : { "aria-label": label })}
        {...(labelledBy === undefined ? {} : { "aria-labelledby": labelledBy })}
      >
        <SelectValue {...(placeholder === undefined ? {} : { placeholder })} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            {...(option.disabled ? { disabled: true } : {})}
          >
            {option.icon ?? null}
            <span className="select-main">{option.label}</span>
            {option.note === undefined || option.note === "" ? null : (
              <span className="select-note" data-tone={option.tone}>
                {option.note}
              </span>
            )}
          </SelectItem>
        ))}
      </SelectContent>
    </BaseSelect.Root>
  );
}
