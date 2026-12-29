import type { I18n } from "@apex-hub/web-kit";
import { askTerminal, CloseTerminal, TerminalList, terminalTitle } from "@apex-hub/web-terminal";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { AskedClose, TerminalActs, TerminalTab } from "./terminal-page";

const isDark = (): boolean => document.documentElement.classList.contains("dark");

export function TerminalRoom({
  i18n,
  acts,
  ids,
  live,
  onTabs,
}: {
  readonly i18n: I18n;
  readonly acts: TerminalActs;
  readonly ids: string;
  readonly live: boolean;
  readonly onTabs: (tabs: ReadonlyMap<string, TerminalTab>) => void;
}) {
  const { seats } = acts;
  const [asked, setAsked] = useState<readonly AskedClose[]>([]);
  const [listing, setListing] = useState(false);
  const names = useSyncExternalStore(seats.subscribe, seats.names);
  useLayoutEffect(() => {
    acts.onAsk = (one) => setAsked((list) => [...list.filter(({ id }) => id !== one.id), one]);
    acts.onList = () => setListing(true);
    seats.paint(isDark());
    const watcher = new MutationObserver(() => seats.paint(isDark()));
    watcher.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => watcher.disconnect();
  }, [acts, seats]);
  useEffect(() => seats.keep(new Set(ids.split(" "))), [seats, ids]);
  useEffect(() => {
    if (!live) {
      return;
    }
    seats.check();
    seats.refresh().catch(() => undefined);
    const back = (): void => {
      if (document.visibilityState === "visible") {
        seats.check();
      }
    };
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("online", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [seats, live]);
  useLayoutEffect(() => {
    onTabs(
      new Map(
        ids.split(" ").map((id) => {
          const name = names.get(id);
          return [
            id,
            {
              title: name === undefined ? "" : terminalTitle(i18n, name),
              ...(name === undefined ? {} : { place: { grantId: name.grantId, cwd: name.home } }),
              onNew: () => acts.openNew(id),
              onWish: (wish) => askTerminal(id, wish),
              onList: () => acts.onList(),
            },
          ];
        }),
      ),
    );
  }, [i18n, acts, ids, names, onTabs]);
  const [question] = asked;
  if (question === undefined) {
    return listing ? (
      <TerminalList
        i18n={i18n}
        seats={seats}
        onOpen={(id) => {
          setListing(false);
          acts.show(id);
        }}
        onEnd={acts.close}
        onClose={() => setListing(false)}
      />
    ) : null;
  }
  const answer = (then: (id: string) => void) => (): void => {
    setAsked((list) => list.slice(1));
    then(question.id);
  };
  return (
    <CloseTerminal
      key={question.id}
      i18n={i18n}
      name={question.name}
      onClose={answer(acts.closeSurely)}
      onKeep={answer(acts.keepOpen)}
    />
  );
}
