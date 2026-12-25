import type { Row } from "@apex-hub/core-transcript";
import { type I18n, Tip } from "@apex-hub/web-kit";
import { Layers, LoaderCircle } from "lucide-react";
import { useState } from "react";

type ToolRow = Extract<Row, { type: "tool" }>;

export type ToBackground = (toolUseId: string) => void | Promise<void>;

export function canMove({ result, cut, task }: ToolRow, live: boolean | undefined): boolean {
  return (
    live !== false &&
    result === null &&
    cut !== true &&
    task !== undefined &&
    task.taskId !== "" &&
    task.status === "running" &&
    !task.background
  );
}

export function MoveButton({
  i18n,
  toolUseId,
  onMove,
}: {
  readonly i18n: I18n;
  readonly toolUseId: string;
  readonly onMove: ToBackground;
}) {
  const [moving, setMoving] = useState(false);
  const move = (): void => {
    setMoving(true);
    Promise.resolve(onMove(toolUseId)).catch(() => setMoving(false));
  };
  return (
    <Tip label={i18n.t("chat.move.why")}>
      <button
        type="button"
        className="btn btn-ghost btn-sm to-back"
        aria-label={i18n.t("chat.move")}
        aria-busy={moving || undefined}
        disabled={moving}
        onClick={move}
      >
        {moving ? <LoaderCircle className="icon-sm spin" /> : <Layers className="icon-sm" />}
        <span className="to-back-t">{i18n.t("chat.move")}</span>
      </button>
    </Tip>
  );
}
