import { useState } from "react";

export type AvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

export interface AvatarProps {
  readonly name: string;
  readonly src?: string | null;
  readonly size?: AvatarSize;
  readonly square?: boolean;
  readonly status?: "online" | "busy" | "away" | null;
  readonly className?: string;
}

const STATUS_COLOR = {
  online: "var(--success)",
  busy: "var(--destructive)",
  away: "var(--warning)",
} as const;

export function avatarInitials(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "")
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toLocaleUpperCase() ?? "");
  const joined = letters.join("");
  return joined === "" ? "?" : joined;
}

export function Avatar({ name, src, size = "md", square = false, status = null, className }: AvatarProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const showImage = typeof src === "string" && src !== "" && failed !== src;
  const classes = [
    "avatar",
    size === "md" ? "" : `avatar-${size}`,
    square ? "avatar-square" : "",
    className ?? "",
  ]
    .filter((part) => part !== "")
    .join(" ");
  return (
    <span className={classes} role="img" aria-label={name}>
      <span className="avatar-fallback" aria-hidden="true">
        {avatarInitials(name)}
      </span>
      {showImage ? <img src={src} alt="" onError={() => setFailed(src)} /> : null}
      {status === null ? null : (
        <span className="avatar-badge" aria-hidden="true" style={{ background: STATUS_COLOR[status] }} />
      )}
    </span>
  );
}
