import { type SentFiles, type ToolRow, toolLabel } from "@apex-hub/core-transcript";
import { ArrowUp, CircleX, LoaderCircle } from "lucide-react";
import { Fragment } from "react";

export function SentFilesRow({
  row,
  sent: { files, caption },
  trouble,
  slot,
}: {
  readonly row: ToolRow;
  readonly sent: SentFiles;
  readonly trouble: string;
  readonly slot: Readonly<Record<string, unknown>>;
}) {
  const failed = row.denied !== undefined || row.result?.isError === true;
  const waits = row.result === null && row.denied === undefined && row.cut !== true;
  return (
    <li
      className="ev ev-step ev-sent"
      {...slot}
      data-failed={failed || undefined}
      data-pending={waits || undefined}
    >
      <ArrowUp className="icon-sm" />
      <p className="sent-names">
        <b>{toolLabel(row.name)}</b>
        {files.map(({ path, name }, index) => (
          <Fragment key={path}>
            {" "}
            <span
              {...(failed ? {} : { role: "button", tabIndex: 0, "data-path": path, "data-view": true })}
              className="sent-file"
              title={path}
            >
              {name}
            </span>
            {index < files.length - 1 ? "," : null}
          </Fragment>
        ))}
      </p>
      {failed ? (
        <CircleX className="icon-sm tone-bad" />
      ) : waits ? (
        <LoaderCircle className="icon-sm tool-spin" />
      ) : null}
      {caption === "" ? null : <p className="sent-say">{caption}</p>}
      {trouble === "" ? null : <p className="sent-say tone-bad">{trouble}</p>}
    </li>
  );
}
