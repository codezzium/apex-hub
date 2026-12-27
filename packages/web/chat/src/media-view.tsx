import type { I18n } from "@apex-hub/web-kit";
import { useEffect, useRef, useState } from "react";
import { type FileTrouble, TroubleNote } from "./file-trouble";

export interface Media {
  readonly kind: "video" | "audio";
  readonly name: string;
  readonly src: string;
}

export function MediaView({
  i18n,
  media: { kind, name, src },
  from,
  onAgain,
}: {
  readonly i18n: I18n;
  readonly media: Media;
  readonly from: number;
  readonly onAgain: (at: number) => void;
}) {
  const player = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [trouble, setTrouble] = useState<FileTrouble | null>(null);
  const [soundOnly, setSoundOnly] = useState(false);
  const reached = useRef(from);
  useEffect(() => {
    const element = player.current;
    if (element === null) {
      return;
    }
    element.src = src;
    return () => {
      element.pause();
      element.removeAttribute("src");
      element.load();
    };
  }, [src]);
  if (trouble !== null) {
    return <TroubleNote i18n={i18n} trouble={trouble} onAgain={() => onAgain(reached.current)} />;
  }
  const Player = kind;
  return (
    <>
      <Player
        ref={player}
        className={soundOnly ? "fv-player fv-pictureless" : "fv-player"}
        controls
        playsInline
        preload="metadata"
        aria-label={name}
        data-first-focus
        tabIndex={0}
        onLoadedMetadata={({ currentTarget }) => {
          if (from > 0) {
            currentTarget.currentTime = from;
          }
          setSoundOnly(kind === "video" && player.current?.videoWidth === 0);
        }}
        onTimeUpdate={({ currentTarget }) => {
          reached.current = currentTarget.currentTime;
        }}
        onError={({ currentTarget }) => {
          if (currentTarget.hasAttribute("src")) {
            reached.current = currentTarget.currentTime || reached.current;
            currentTarget.closest<HTMLElement>(".fv-body")?.focus({ preventScroll: true });
            setTrouble(currentTarget.readyState > 0 ? "stopped" : "unplayable");
          }
        }}
      />
      {soundOnly ? <p className="fv-sound">{i18n.t("chat.fileView.soundOnly")}</p> : null}
    </>
  );
}
