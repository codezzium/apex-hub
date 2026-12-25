import type { SessionSummary } from "@apex-hub/protocol";
import type { I18n } from "@apex-hub/web-kit";
import type { HubSnapshot, HubStore } from "@apex-hub/web-store";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { callingBack, doneIds, keepIds } from "./view-model";

const NAME = "apex-hub";
const SETTLE_MS = 800;
const NOBODY: ReadonlySet<string> = new Set();

function watchTab(changed: () => void): () => void {
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
}

const tabInFront = (): boolean => document.visibilityState === "visible";

export interface Reading {
  readonly calls: readonly SessionSummary[];
  readonly settling: ReadonlySet<string>;
  readonly onFollow: (atBottom: boolean) => void;
}

function useSettling(done: ReadonlySet<string>, loaded: boolean): ReadonlySet<string> {
  const [settled, setSettled] = useState<ReadonlySet<string>>(NOBODY);
  const known = useRef(false);
  const settling = loaded && known.current ? [...done].filter((id) => !settled.has(id)) : [];
  useEffect(() => {
    if (!loaded) {
      return;
    }
    if (!known.current) {
      known.current = true;
      setSettled(done);
      return;
    }
    if ([...settled].some((id) => !done.has(id))) {
      setSettled(new Set([...settled].filter((id) => done.has(id))));
    }
    if (![...done].some((id) => !settled.has(id))) {
      return;
    }
    const timer = setTimeout(() => setSettled(done), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [done, loaded, settled]);
  const last = useRef(NOBODY);
  last.current = keepIds(last.current, settling);
  return last.current;
}

export function useReading(
  store: HubStore,
  hub: HubSnapshot,
  currentId: string | null,
  covered: boolean,
): Reading {
  const inFront = useSyncExternalStore(watchTab, tabInFront);
  const [atBottom, onFollow] = useState(true);
  const visit = useRef<{ readonly id: string; readonly content: number } | null>(null);
  const feed = currentId === null ? undefined : hub.feeds.get(currentId);
  const summary =
    currentId === null ? undefined : (hub.sessions.get(currentId) ?? hub.archived.get(currentId));
  const here = inFront && !covered ? currentId : null;
  const reading = here !== null && atBottom && feed?.loaded === true ? here : null;
  useEffect(() => {
    if (visit.current !== null && visit.current.id !== currentId) {
      visit.current = null;
    }
  }, [currentId]);
  useEffect(() => {
    if (reading === null || summary?.state == null || feed === undefined) {
      return;
    }
    const content = Math.max(summary.state.contentSeq, feed.state?.contentSeq ?? 0);
    if (visit.current !== null && content <= visit.current.content) {
      return;
    }
    if (store.seen(reading)) {
      visit.current = { id: reading, content };
    }
  }, [store, reading, summary, feed]);
  const last = useRef(NOBODY);
  const done = useMemo(() => {
    last.current = keepIds(last.current, doneIds(hub.sessions.values(), here));
    return last.current;
  }, [hub.sessions, here]);
  const settling = useSettling(done, hub.sidebarLoaded);
  const calls = useMemo(
    () => callingBack(hub.sessions.values(), here, settling),
    [hub.sessions, here, settling],
  );
  return { calls, settling, onFollow };
}

export function tabTitle(i18n: I18n, calls: number, session: string | null): string {
  const place = session === null || session === "" ? NAME : `${session} · ${NAME}`;
  return calls === 0
    ? place
    : `${i18n.t(calls === 1 ? "app.calls.one" : "app.calls.other", { n: calls })} · ${place}`;
}

export function useTabTitle(title: string): void {
  useEffect(() => {
    document.title = title;
  }, [title]);
  useEffect(
    () => () => {
      document.title = NAME;
    },
    [],
  );
}
