import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import { cls } from "./cls";

type WithClass<Props> = Omit<Props, "className"> & { readonly className?: string };

export function Checkbox({ className, ...props }: WithClass<BaseCheckbox.Root.Props>) {
  return <BaseCheckbox.Root className={cls("checkbox", className)} {...props} />;
}

export function RadioGroup({ className, ...props }: WithClass<BaseRadioGroup.Props>) {
  return <BaseRadioGroup className={cls("radio-group", className)} {...props} />;
}

export type RadioProps = WithClass<BaseRadio.Root.Props> & {
  readonly look?: "dot" | "plain";
};

export function Radio({ className, look = "dot", ...props }: RadioProps) {
  return <BaseRadio.Root className={cls(look === "dot" && "radio", className)} {...props} />;
}
