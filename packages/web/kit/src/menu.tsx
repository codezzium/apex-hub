import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Check } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
import { Tip } from "./tooltip";

export interface MenuItem {
  readonly key: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly checked?: boolean;
  readonly danger?: boolean;
  readonly hint?: string;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}

export interface MenuSection {
  readonly key: string;
  readonly title?: string;
  readonly items: readonly MenuItem[];
}

export interface MenuProps {
  readonly className: string;
  readonly title?: string;
  readonly children: ReactNode;
  readonly sections: readonly MenuSection[];
  readonly align?: "start" | "end";
  readonly side?: "top" | "bottom";
  readonly defaultOpen?: boolean;
}

function Entry({ item }: { readonly item: MenuItem }) {
  const mark = (
    <span className="menu-mark">
      {item.checked === true ? <Check className="icon-sm" /> : (item.icon ?? null)}
    </span>
  );
  if (item.checked === undefined) {
    return (
      <BaseMenu.Item
        className="menu-item"
        disabled={item.disabled === true}
        data-danger={item.danger || undefined}
        onClick={item.onSelect}
      >
        {mark}
        {item.label}
        {item.hint === undefined ? null : <kbd className="menu-hint">{item.hint}</kbd>}
      </BaseMenu.Item>
    );
  }
  return (
    <BaseMenu.CheckboxItem
      className="menu-item"
      checked={item.checked}
      closeOnClick
      disabled={item.disabled === true}
      data-danger={item.danger || undefined}
      onCheckedChange={() => item.onSelect()}
    >
      {mark}
      {item.label}
    </BaseMenu.CheckboxItem>
  );
}

function Panel({
  sections,
  side,
  align,
  anchor,
}: Pick<MenuProps, "sections" | "side" | "align"> & { readonly anchor?: DOMRect }) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        className="menu-positioner"
        side={side}
        align={align}
        sideOffset={6}
        {...(anchor === undefined ? {} : { anchor: { getBoundingClientRect: () => anchor } })}
      >
        <BaseMenu.Popup className="menu">
          {sections.map((section, index) => (
            <Fragment key={section.key}>
              {index > 0 ? <BaseMenu.Separator className="menu-sep" /> : null}
              <BaseMenu.Group className="menu-group">
                {section.title === undefined ? null : (
                  <BaseMenu.GroupLabel className="menu-title">{section.title}</BaseMenu.GroupLabel>
                )}
                {section.items.map((item) => (
                  <Entry key={item.key} item={item} />
                ))}
              </BaseMenu.Group>
            </Fragment>
          ))}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export function Menu({
  className,
  title,
  children,
  sections,
  align = "start",
  side = "bottom",
  defaultOpen = false,
}: MenuProps) {
  return (
    <BaseMenu.Root defaultOpen={defaultOpen}>
      <Tip label={title}>
        <BaseMenu.Trigger className={className} aria-label={title}>
          {children}
        </BaseMenu.Trigger>
      </Tip>
      <Panel sections={sections} side={side} align={align} />
    </BaseMenu.Root>
  );
}

export function MenuAt({
  anchor,
  sections,
  onClose,
}: {
  readonly anchor: DOMRect;
  readonly sections: readonly MenuSection[];
  readonly onClose: () => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <BaseMenu.Root
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(shown) => {
        if (!shown) {
          onClose();
        }
      }}
    >
      <Panel sections={sections} side="bottom" align="start" anchor={anchor} />
    </BaseMenu.Root>
  );
}
