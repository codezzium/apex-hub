export type ProgressTone = "primary" | "success" | "info" | "warning" | "destructive";
export type ProgressSize = "sm" | "md" | "lg";

export interface ProgressProps {
  readonly value: number | null;
  readonly max?: number;
  readonly label: string;
  readonly tone?: ProgressTone;
  readonly size?: ProgressSize;
  readonly className?: string;
}

export function progressPercent(value: number | null, max: number): number | null {
  if (value === null || !Number.isFinite(value) || max <= 0) {
    return null;
  }
  return Math.min(100, Math.max(0, (value / max) * 100));
}

export function Progress({
  value,
  max = 100,
  label,
  tone = "primary",
  size = "md",
  className,
}: ProgressProps) {
  const percent = progressPercent(value, max);
  const classes = [
    "progress",
    tone === "primary" ? "" : `progress-${tone}`,
    size === "md" ? "" : `progress-${size}`,
    className ?? "",
  ]
    .filter((part) => part !== "")
    .join(" ");
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={percent === null ? undefined : (value ?? undefined)}
      data-indeterminate={percent === null ? "" : undefined}
      className={classes}
    >
      <div className="progress-bar" style={percent === null ? undefined : { width: `${percent}%` }} />
    </div>
  );
}
