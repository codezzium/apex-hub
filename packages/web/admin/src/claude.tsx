import { problemLine, reasonText } from "@apex-hub/web-kit";
import { Box, Server } from "lucide-react";
import type { AdminContext } from "./context";
import { counted, RowLink, when } from "./parts";
import { adminHref } from "./route";
import { byName, liveTargets, strayed, updateText } from "./status";

export function ClaudePage({ ctx }: { readonly ctx: AdminContext }) {
  const { i18n, updates, all } = ctx;
  if (updates === null) {
    return <p className="adm-empty">{i18n.t("admin.updates.never")}</p>;
  }
  const order = byName(i18n);
  const shown = liveTargets(updates, all)
    .filter((target) => target.state !== "current")
    .sort((a, b) => order(a.machineName, b.machineName) || order(a.osUser, b.osUser));
  const stray = shown.filter(strayed).length;
  const away = shown.filter((target) => target.state === "unreachable").length;
  const moving = updates.running || shown.some((target) => target.state === "updating");
  const known = updates.latest !== null && updates.checkedAt !== null;
  return (
    <>
      <p className="adm-headline" role="status" data-tone={stray > 0 && !moving ? "bad" : undefined}>
        {moving
          ? i18n.t("admin.updates.moving")
          : !known
            ? i18n.t("admin.updates.never")
            : stray > 0
              ? counted(i18n, "admin.updates.stray", stray)
              : away > 0
                ? counted(i18n, "admin.updates.away", away)
                : i18n.t("admin.updates.allCurrent")}
      </p>
      {!known && updates.everyMinutes !== null ? null : (
        <p className="adm-lead">
          {known
            ? i18n.t("admin.updates.latest", {
                version: updates.latest ?? "",
                time: when(i18n, updates.checkedAt ?? 0),
              })
            : null}
          {updates.everyMinutes === null ? <span>{i18n.t("admin.updates.offShort")}</span> : null}
        </p>
      )}
      {updates.error === null ? null : (
        <p className="tone-bad adm-small" role="alert">
          {i18n.t("admin.updates.unread")}
        </p>
      )}
      {shown.length === 0 ? null : (
        <ul className="adm-box">
          {shown.map((target) => {
            const placed = all.find((item) => item.machine.id === target.machineId);
            return (
              <RowLink
                key={`${target.machineId}/${target.osUser}`}
                href={adminHref({ page: "machine", id: target.machineId })}
                icon={
                  placed?.machine.kind === "container" ? (
                    <Box className="icon-sm" />
                  ) : (
                    <Server className="icon-sm" />
                  )
                }
                name={target.machineName}
                badge={target.osUser}
                foot={target.reason === undefined ? undefined : problemLine(reasonText(i18n, target.reason))}
                note={{
                  text: updateText(i18n, target),
                  tone:
                    target.state === "failed"
                      ? "bad"
                      : target.state === "updating"
                        ? "busy"
                        : target.state === "updated"
                          ? null
                          : "warn",
                }}
              />
            );
          })}
        </ul>
      )}
      <details className="adm-more">
        <summary>{i18n.t("admin.updates.how")}</summary>
        <p className="muted">
          {updates.everyMinutes === null
            ? i18n.t("admin.updates.off")
            : i18n.t("admin.updates.lead", { minutes: updates.everyMinutes })}
        </p>
      </details>
    </>
  );
}
