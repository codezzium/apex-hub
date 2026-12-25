import { FILE_LIMITS } from "@apex-hub/protocol";
import { type I18n, Tip } from "@apex-hub/web-kit";
import { FileText, RotateCw, X } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { type FileChip, type FilePort, fileSize, isStuck, useFiles } from "./files";

const NO_CHIPS: readonly FileChip[] = [];

function noteOf(i18n: I18n, chip: FileChip): string {
  if (chip.state === "failed") {
    return i18n.t(chip.fault === "failed" ? "chat.files.failed" : "chat.files.gone");
  }
  if (chip.state === "tooLarge") {
    return chip.size > FILE_LIMITS.fileBytes
      ? i18n.t("chat.files.tooLarge", { limit: FILE_LIMITS.fileBytes / 1024 / 1024 })
      : i18n.t("chat.files.tooBig");
  }
  return fileSize(i18n, chip.size);
}

function tellApart(chips: readonly FileChip[]): ReadonlyMap<string, string> {
  return new Map(
    chips.map((chip) => {
      const same = chips.filter((other) => other.name === chip.name);
      return [
        chip.id,
        same.length === 1 ? chip.name : `${chip.name} (${same.indexOf(chip) + 1}/${same.length})`,
      ];
    }),
  );
}

const STUCK = '.file:is([data-state="failed"], [data-state="tooLarge"])';
const PAUSE_MS = 200;

function showStuck(strip: HTMLElement): void {
  if (strip.querySelector(":focus-visible") !== null) {
    return;
  }
  const box = strip.getBoundingClientRect();
  const away = [...strip.querySelectorAll(STUCK)].map((chip) => {
    const at = chip.getBoundingClientRect();
    return Math.trunc(at.left < box.left ? at.left - box.left : Math.max(0, at.right - box.right));
  });
  if (away[0] !== undefined && !away.includes(0)) {
    strip.scrollLeft += away[0];
  }
}

function ChipPicture({
  i18n,
  name,
  picture,
}: {
  readonly i18n: I18n;
  readonly name: string;
  readonly picture: string | null;
}) {
  return picture === null ? (
    <span className="file-pic">
      <FileText className="icon-sm" />
    </span>
  ) : (
    <button
      type="button"
      className="file-pic"
      data-picture={name}
      aria-label={i18n.t("chat.picture.open", { name })}
    >
      <img src={picture} alt="" />
    </button>
  );
}

export const FileTray = memo(function FileTray({
  i18n,
  files,
  sessionId,
  note,
  asked,
  onEmpty,
}: {
  readonly i18n: I18n;
  readonly files: FilePort;
  readonly sessionId: string;
  readonly note: string | null;
  readonly asked: number;
  readonly onEmpty: () => void;
}) {
  const chips = useFiles(files, (port) => port.list(sessionId), NO_CHIPS);
  const list = useRef<HTMLUListElement>(null);
  const count = useRef(0);
  const answered = useRef(asked);
  const stuck = chips.filter(isStuck);
  const stuckIds = stuck.map((chip) => chip.id).join(" ");
  const names = tellApart(chips);
  const nameOf = (chip: FileChip): string => names.get(chip.id) ?? chip.name;
  useLayoutEffect(() => {
    const strip = list.current;
    const added = chips.length > count.current;
    count.current = chips.length;
    if (strip === null || !added) {
      return;
    }
    if (strip.querySelector(STUCK) === null) {
      strip.scrollLeft = strip.scrollWidth;
    } else {
      showStuck(strip);
    }
  }, [chips.length]);
  useEffect(() => {
    const strip = list.current;
    const pressed = asked !== answered.current;
    answered.current = asked;
    if (strip === null || stuckIds === "") {
      return;
    }
    const timer = setTimeout(() => showStuck(strip), pressed ? 0 : PAUSE_MS);
    return () => clearTimeout(timer);
  }, [stuckIds, asked]);
  const remove = (id: string, item: Element | null): void => {
    const beside = item?.nextElementSibling ?? item?.previousElementSibling;
    beside?.querySelector<HTMLElement>(".file-x")?.focus();
    files.remove(sessionId, id);
    if (beside == null) {
      onEmpty();
    }
  };
  const troubles = stuck.map((chip) => `${nameOf(chip)}: ${noteOf(i18n, chip)}`).join(", ");
  return (
    <>
      <span className="say" role="status">
        {[note ?? "", troubles].filter((part) => part !== "").join(" ")}
      </span>
      {chips.length === 0 ? null : (
        <ul
          className="files"
          ref={list}
          aria-label={i18n.t("chat.files.list")}
          onWheel={(event) => {
            event.currentTarget.scrollLeft += event.deltaX === 0 ? event.deltaY : 0;
          }}
        >
          {chips.map((chip) => (
            <li
              key={chip.id}
              className="file"
              data-key={chip.id}
              data-state={chip.state}
              aria-busy={chip.state === "uploading" || undefined}
            >
              {chip.state === "failed" && chip.fault !== "lost" ? (
                <Tip label={i18n.t("chat.files.retry")}>
                  <button
                    type="button"
                    className="file-pic"
                    aria-label={i18n.t("chat.files.retryName", { name: nameOf(chip) })}
                    onClick={(event) => {
                      event.currentTarget.closest("li")?.querySelector<HTMLElement>(".file-x")?.focus();
                      files.retry(sessionId, chip.id);
                    }}
                  >
                    <RotateCw className="icon-sm" />
                  </button>
                </Tip>
              ) : (
                <ChipPicture i18n={i18n} name={nameOf(chip)} picture={chip.picture} />
              )}
              <span className="file-text">
                <Tip label={chip.name}>
                  <span className="file-name">{chip.name}</span>
                </Tip>
                {chip.state === "uploading" ? null : (
                  <small className="file-note">{noteOf(i18n, chip)}</small>
                )}
              </span>
              <button
                type="button"
                className="file-x"
                aria-label={i18n.t("chat.files.remove", { name: nameOf(chip) })}
                onClick={(event) => remove(chip.id, event.currentTarget.closest("li"))}
              >
                <X className="icon-sm" />
              </button>
              <span className="file-line" style={{ scale: `${chip.done} 1` }} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
});
