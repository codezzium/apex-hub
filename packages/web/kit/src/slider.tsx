import { Slider as BaseSlider } from "@base-ui/react/slider";
import { useState } from "react";
import { cls } from "./cls";

type WithClass<Props> = Omit<Props, "className"> & { readonly className?: string };

export type SliderProps<Value extends number | readonly number[]> = WithClass<
  BaseSlider.Root.Props<Value>
> & {
  readonly thumbLabel?: string;
  readonly size?: "sm" | "md";
};

function Thumb({ index, label }: { readonly index: number; readonly label: string | undefined }) {
  const [ring, setRing] = useState(false);
  return (
    <BaseSlider.Thumb
      index={index}
      aria-label={label}
      className="slider-thumb"
      data-focus-visible={ring || undefined}
      onFocus={(event) => setRing(event.target.matches(":focus-visible"))}
      onBlur={() => setRing(false)}
    />
  );
}

export function Slider<Value extends number | readonly number[]>({
  className,
  children,
  thumbLabel,
  size = "md",
  thumbAlignment = "edge",
  ...props
}: SliderProps<Value>) {
  const shown = props.value ?? props.defaultValue;
  const keys = Array.from(
    { length: Array.isArray(shown) ? shown.length : 1 },
    (_, index) => `thumb-${index}`,
  );
  return (
    <BaseSlider.Root
      className={cls("slider", size === "sm" && "slider-sm", className)}
      thumbAlignment={thumbAlignment}
      {...props}
    >
      {children}
      <BaseSlider.Control className="slider-control">
        <BaseSlider.Track className="slider-track">
          <BaseSlider.Indicator className="slider-indicator" />
        </BaseSlider.Track>
        {keys.map((key, index) => (
          <Thumb key={key} index={index} label={thumbLabel} />
        ))}
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}

export function SliderLabel({ className, ...props }: WithClass<BaseSlider.Label.Props>) {
  return <BaseSlider.Label className={cls("label", className)} {...props} />;
}

export function SliderValue({ className, ...props }: WithClass<BaseSlider.Value.Props>) {
  return <BaseSlider.Value className={cls("slider-value", className)} {...props} />;
}
