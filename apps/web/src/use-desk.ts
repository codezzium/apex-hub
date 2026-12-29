import { isSmall, viewTransition } from "@apex-hub/web-kit";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  activeView,
  type Desk,
  EMPTY_DESK,
  fitsIn,
  groupsOf,
  hashOf,
  narrowPanes,
  openIn,
  packDesk,
  readDesk,
  type TellsAbout,
  type View,
  viewFromHash,
} from "./desk";
import type { LayoutPrefs } from "./prefs";

export interface Desks {
  readonly at: string;
  readonly all: Readonly<Record<string, Desk>>;
}

export interface Change {
  readonly keep?: "push" | "replace";
  readonly still?: boolean;
  readonly also?: () => void;
  readonly after?: () => void;
}

export const deskOf = ({ at, all }: Desks): Desk => all[at] ?? EMPTY_DESK;
export const withDesk = (desks: Desks, at: string, desk: Desk): Desks =>
  desks.at === at && deskOf(desks) === desk ? desks : { at, all: { ...desks.all, [at]: desk } };

const isSplit = (desk: Desk): boolean => groupsOf(desk).length > 1;

export function writeHash(view: View, keep: "replace" | "push" = "replace"): void {
  const hash = hashOf(view);
  if (location.hash !== hash) {
    const url = hash === "" ? location.pathname + location.search : hash;
    if (keep === "push") {
      history.pushState(null, "", url);
    } else {
      history.replaceState(null, "", url);
    }
  }
}

export function keptDesks(prefs: LayoutPrefs): Desks {
  const { at, all } = prefs.desks();
  return {
    at: prefs.space() ?? at,
    all: Object.fromEntries(Object.entries(all).map(([space, kept]) => [space, readDesk(kept)])),
  };
}

function firstDesks(prefs: LayoutPrefs): Desks {
  const kept = keptDesks(prefs);
  const { at } = kept;
  const all = isSmall() ? {} : kept.all;
  const view = viewFromHash(location.hash);
  return view.kind === "none"
    ? { at, all }
    : { at, all: { ...all, [at]: openIn(all[at] ?? EMPTY_DESK, view) } };
}

function settledAt(desks: Desks, spaceId: string, known: ReadonlySet<string>): Desks {
  if (known.has(desks.at)) {
    return { ...desks, at: spaceId };
  }
  const { [desks.at]: carried = EMPTY_DESK, ...all } = desks.all;
  const view = activeView(carried);
  const there = all[spaceId] ?? EMPTY_DESK;
  if (view.kind === "none") {
    return { at: spaceId, all };
  }
  return { at: spaceId, all: { ...all, [spaceId]: there.root === null ? carried : openIn(there, view) } };
}

export function useDesks({
  prefs,
  spaceId,
  spaces,
  about,
  saves,
}: {
  readonly prefs: LayoutPrefs;
  readonly spaceId: string | null;
  readonly spaces: ReadonlySet<string>;
  readonly about: TellsAbout;
  readonly saves: boolean;
}): {
  readonly desk: Desk;
  readonly latest: RefObject<Desks>;
  readonly change: (next: (desks: Desks) => Desks, how?: Change) => void;
  readonly set: (next: (desks: Desks) => Desks) => void;
} {
  const [desks, setDesks] = useState(() => firstDesks(prefs));
  const latest = useRef(desks);
  const set = useCallback((next: (desks: Desks) => Desks) => {
    latest.current = next(latest.current);
    setDesks(latest.current);
  }, []);
  const change = useCallback(
    (
      next: (desks: Desks) => Desks,
      { keep = "push", still = false, also = () => undefined, after = () => undefined }: Change = {},
    ) => {
      const before = deskOf(latest.current);
      latest.current = next(latest.current);
      const now = deskOf(latest.current);
      writeHash(activeView(now), keep);
      const draw = (): void => {
        flushSync(() => {
          setDesks(latest.current);
          also();
        });
        after();
      };
      if (still || (now === before && !isSmall()) || isSplit(before) || isSplit(now)) {
        draw();
      } else {
        viewTransition(draw);
      }
    },
    [],
  );
  useLayoutEffect(() => {
    if (spaceId !== null && latest.current.at !== spaceId) {
      set((current) => settledAt(current, spaceId, spaces));
    }
  }, [spaceId, spaces, set]);
  const packed = useMemo(
    () =>
      JSON.stringify({
        at: desks.at,
        all: Object.fromEntries(
          Object.entries(desks.all).flatMap(([space, desk]) => {
            const kept = packDesk(desk, about);
            return kept === null ? [] : [[space, kept]];
          }),
        ),
      }),
    [desks, about],
  );
  useEffect(() => {
    if (saves) {
      prefs.setDesks(packed);
    }
  }, [prefs, saves, packed]);
  return { desk: deskOf(desks), latest, change, set };
}

export interface Room {
  readonly fits: boolean;
  readonly narrow: ReadonlySet<string>;
}

export function useRoom(box: RefObject<HTMLElement | null>, desk: Desk): Room {
  const [fits, setFits] = useState(true);
  const [narrow, setNarrow] = useState("");
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) {
      return;
    }
    let last = "";
    const measure = (draw: (update: () => void) => void): void => {
      const { clientWidth, clientHeight } = element;
      const room = fitsIn(desk, clientWidth, clientHeight);
      const names = narrowPanes(desk, clientWidth, room).join(" ");
      if (clientWidth > 0 && last !== `${room} ${names}`) {
        last = `${room} ${names}`;
        draw(() => {
          setFits(room);
          setNarrow(names);
        });
      }
    };
    measure((update) => update());
    if (typeof ResizeObserver !== "function") {
      return;
    }
    const watcher = new ResizeObserver(() => measure(flushSync));
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [box, desk]);
  return useMemo(() => ({ fits, narrow: new Set(narrow.split(" ")) }), [fits, narrow]);
}

export function focusComposer(): void {
  if (!matchMedia("(pointer: coarse)").matches && document.querySelector(".dialog") === null) {
    const box = document.querySelector<HTMLTextAreaElement>(
      "[data-pane][data-active] :is(.composer, .term-face) textarea",
    );
    box?.focus({ preventScroll: true });
    if (box?.selectionEnd === 0) {
      box.setSelectionRange(box.value.length, box.value.length);
    }
  }
}
