import { Combobox as BaseCombobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, X } from "lucide-react";
import { cls } from "./cls";

type WithClass<Props> = Omit<Props, "className"> & { readonly className?: string };

export const Combobox = BaseCombobox.Root;

export type ComboboxInputProps = Omit<BaseCombobox.Input.Props, "className" | "size"> & {
  readonly className?: string;
  readonly openLabel: string;
  readonly clearLabel?: string;
  readonly size?: "sm" | "md" | "lg";
};

export function ComboboxInput({
  className,
  openLabel,
  clearLabel,
  size = "md",
  ...props
}: ComboboxInputProps) {
  return (
    <BaseCombobox.InputGroup className={cls("combobox-group", className)}>
      <BaseCombobox.Input
        className={cls(
          "input combobox-input",
          size !== "md" && `input-${size}`,
          clearLabel !== undefined && "combobox-input-2",
        )}
        {...props}
      />
      <span className="combobox-actions">
        {clearLabel === undefined ? null : (
          <BaseCombobox.Clear className="combobox-action" aria-label={clearLabel}>
            <X aria-hidden />
          </BaseCombobox.Clear>
        )}
        <BaseCombobox.Trigger className="combobox-action" aria-label={openLabel}>
          <ChevronDown aria-hidden />
        </BaseCombobox.Trigger>
      </span>
    </BaseCombobox.InputGroup>
  );
}

export type ComboboxContentProps = WithClass<BaseCombobox.Popup.Props> &
  Pick<BaseCombobox.Positioner.Props, "side" | "sideOffset" | "align" | "alignOffset">;

export function ComboboxContent({
  className,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  ...props
}: ComboboxContentProps) {
  return (
    <BaseCombobox.Portal>
      <BaseCombobox.Positioner
        className="select-positioner"
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
      >
        <BaseCombobox.Popup className={cls("select-popup combobox-popup", className)} {...props} />
      </BaseCombobox.Positioner>
    </BaseCombobox.Portal>
  );
}

export function ComboboxList({ className, ...props }: WithClass<BaseCombobox.List.Props>) {
  return <BaseCombobox.List className={cls("select-list", className)} {...props} />;
}

export function ComboboxItem({ className, children, ...props }: WithClass<BaseCombobox.Item.Props>) {
  return (
    <BaseCombobox.Item className={cls("select-item", className)} {...props}>
      <span className="select-item-text">{children}</span>
      <BaseCombobox.ItemIndicator className="select-item-mark">
        <Check aria-hidden />
      </BaseCombobox.ItemIndicator>
    </BaseCombobox.Item>
  );
}

export function ComboboxEmpty({ className, ...props }: WithClass<BaseCombobox.Empty.Props>) {
  return <BaseCombobox.Empty className={cls("combobox-empty", className)} {...props} />;
}

export function ComboboxGroup({ className, ...props }: WithClass<BaseCombobox.Group.Props>) {
  return <BaseCombobox.Group className={cls("select-group", className)} {...props} />;
}

export function ComboboxLabel({ className, ...props }: WithClass<BaseCombobox.GroupLabel.Props>) {
  return <BaseCombobox.GroupLabel className={cls("select-label", className)} {...props} />;
}
