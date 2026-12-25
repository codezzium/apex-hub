import type { SVGProps } from "react";

export type SpinnerVariant = "ticks" | "ring";
export type SpinnerSize = "sm" | "md" | "lg" | "xl";

export interface SpinnerProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  readonly variant?: SpinnerVariant;
  readonly size?: SpinnerSize;
  readonly label?: string;
}

const TICKS = [0, 1, 2, 3, 4, 5, 6, 7];

export function spinnerClass(variant: SpinnerVariant, size: SpinnerSize, extra?: string): string {
  return [
    "spinner",
    variant === "ring" ? "spinner-ring" : "",
    size === "md" ? "" : `spinner-${size}`,
    extra ?? "",
  ]
    .filter((part) => part !== "")
    .join(" ");
}

export function Spinner({ variant = "ticks", size = "md", label, className, ...rest }: SpinnerProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      role={label === undefined ? undefined : "status"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      className={spinnerClass(variant, size, className)}
      {...rest}
    >
      {variant === "ticks" ? (
        TICKS.map((index) => (
          <line
            key={index}
            x1="12"
            y1="2.75"
            x2="12"
            y2="6.75"
            stroke="currentColor"
            strokeWidth="2.25"
            strokeLinecap="round"
            opacity={1 - index * 0.11}
            transform={`rotate(${-index * 45} 12 12)`}
          />
        ))
      ) : (
        <>
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.2" />
          <circle
            className="spinner-dash"
            cx="12"
            cy="12"
            r="9"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray="16 60"
            transform="rotate(-90 12 12)"
          />
        </>
      )}
    </svg>
  );
}
