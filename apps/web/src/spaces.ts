import { SPACES_TOPIC, type SpaceDetail, type SpaceSummary } from "@apex-hub/protocol";
import { type Request, type SpacesPort, spacesPort } from "@apex-hub/web-spaces";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { LayoutPrefs } from "./prefs";

export interface SpacesSource {
  readonly port: SpacesPort;
  watch(onChange: () => void): () => void;
}

interface Subscriber {
  request: Request;
  subscribe(
    topic: string,
    handler: {
      after(): number | undefined;
      event(kind: string, data: unknown): void;
      behind(head: number): void;
      head(head: number): boolean;
    },
  ): () => void;
}

export function spacesSource(sync: Subscriber, newId: () => string): SpacesSource {
  return {
    port: spacesPort((op, args, options) => sync.request(op, args, options), newId),
    watch(onChange) {
      return sync.subscribe(SPACES_TOPIC, {
        after: () => undefined,
        behind: () => undefined,
        head: () => false,
        event: (kind) => {
          if (kind === "changed") {
            onChange();
          }
        },
      });
    },
  };
}

export interface SpacesState {
  readonly list: readonly SpaceSummary[] | null;
  readonly current: SpaceSummary | null;
  readonly active: ReadonlySet<string>;
  readonly version: number;
  select(spaceId: string): void;
  reload(): void;
}

const NO_SPACES: ReadonlySet<string> = new Set();

interface Kept {
  readonly details: Map<string, SpaceDetail>;
  readonly stale: Set<string>;
}

const KEPT = new WeakMap<SpacesSource, Kept>();

function keptOf(source: SpacesSource): Kept {
  let found = KEPT.get(source);
  if (found === undefined) {
    found = { details: new Map(), stale: new Set() };
    KEPT.set(source, found);
  }
  return found;
}

function outdate(source: SpacesSource): void {
  const { details, stale } = keptOf(source);
  for (const id of details.keys()) {
    stale.add(id);
  }
}

async function loadDetail(source: SpacesSource, spaceId: string): Promise<void> {
  const detail = await source.port.detail(spaceId);
  const { details, stale } = keptOf(source);
  details.set(detail.space.id, detail);
  stale.delete(detail.space.id);
}

const FRESH_WAIT_MS = 250;

export function freshDetail(source: SpacesSource, spaceId: string): Promise<void> {
  const { details, stale } = keptOf(source);
  if (details.has(spaceId)) {
    stale.add(spaceId);
  }
  return Promise.race([
    loadDetail(source, spaceId).catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, FRESH_WAIT_MS)),
  ]);
}

function prefetch(source: SpacesSource, list: readonly SpaceSummary[]): void {
  const { details } = keptOf(source);
  const ids = new Set(list.map((space) => space.id));
  for (const id of details.keys()) {
    if (!ids.has(id)) {
      details.delete(id);
    }
  }
  for (const space of list) {
    loadDetail(source, space.id).catch(() => undefined);
  }
}

export function useSpaces(
  source: SpacesSource | undefined,
  prefs: LayoutPrefs,
  live: boolean,
  fail: (error: unknown) => void,
): SpacesState {
  const [list, setList] = useState<readonly SpaceSummary[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(() => prefs.space());
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => {
    if (source !== undefined) {
      outdate(source);
      source.port.list().then((next) => {
        setList(next);
        prefetch(source, next);
      }, fail);
    }
    setVersion((value) => value + 1);
  }, [source, fail]);
  useEffect(() => {
    if (source === undefined || !live) {
      return;
    }
    reload();
    return source.watch(reload);
  }, [source, live, reload]);
  const select = useCallback(
    (spaceId: string) => {
      setChosen(spaceId);
      prefs.setSpace(spaceId);
    },
    [prefs],
  );
  const current = useMemo(
    () =>
      list === null
        ? null
        : (list.find((space) => space.id === chosen) ??
          list.find((space) => space.kind === "personal") ??
          null),
    [list, chosen],
  );
  const active = useMemo(
    () =>
      list === null
        ? NO_SPACES
        : new Set(list.filter((space) => space.status === "active").map((space) => space.id)),
    [list],
  );
  return { list, current, active, version, select, reload };
}

export function useSpaceDetail(
  source: SpacesSource | undefined,
  spaceId: string | null,
  wanted: boolean,
  version: number,
  fail: (error: unknown) => void,
): { readonly detail: SpaceDetail | null; readonly stale: boolean; readonly refresh: () => void } {
  const [, setLoaded] = useState(0);
  const [nudge, setNudge] = useState(0);
  useEffect(() => {
    if (source === undefined || spaceId === null || !wanted || version < 0 || nudge < 0) {
      return;
    }
    let alive = true;
    loadDetail(source, spaceId).then(
      () => {
        if (alive) {
          setLoaded((count) => count + 1);
        }
      },
      (error: unknown) => {
        if (alive) {
          fail(error);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [source, spaceId, wanted, version, nudge, fail]);
  const refresh = useCallback(() => setNudge((value) => value + 1), []);
  const kept = spaceId === null || source === undefined ? null : keptOf(source);
  return {
    detail: kept?.details.get(spaceId ?? "") ?? null,
    stale: kept?.stale.has(spaceId ?? "") ?? false,
    refresh,
  };
}
