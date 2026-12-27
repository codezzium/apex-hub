const PAGES = 40;
const PATHS = 600;
const PLACES = 200;
const FRESH_MS = 6 * 60 * 60 * 1000;

export interface Seen {
  readonly path: string;
  readonly dest: string;
  readonly referer: string | null;
}

interface PageSeen {
  at: number;
  readonly paths: Map<string, string>;
}

export interface Learned {
  note(place: string, seen: Seen): void;
  page(place: string, path: string): ReadonlyMap<string, string> | null;
  forget(place: string): void;
}

export function createLearned(now: () => number): Learned {
  const places = new Map<string, Map<string, PageSeen>>();

  const trimmed = <V>(map: Map<string, V>, most: number): void => {
    for (const key of map.keys()) {
      if (map.size <= most) {
        return;
      }
      map.delete(key);
    }
  };

  return {
    note(place, { path, dest, referer }) {
      const pages = places.get(place) ?? new Map<string, PageSeen>();
      places.delete(place);
      places.set(place, pages);
      trimmed(places, PLACES);
      if (dest === "document") {
        const known = pages.get(path);
        pages.delete(path);
        pages.set(path, { at: now(), paths: known?.paths ?? new Map() });
        trimmed(pages, PAGES);
        return;
      }
      if (referer === null) {
        return;
      }
      for (const [page, seen] of pages) {
        if ((page === referer || seen.paths.has(referer)) && seen.paths.size < PATHS) {
          seen.paths.set(path, seen.paths.get(path) ?? dest);
        }
      }
    },
    page(place, path) {
      const seen = places.get(place)?.get(path);
      return seen === undefined || now() - seen.at > FRESH_MS ? null : seen.paths;
    },
    forget(place) {
      places.delete(place);
    },
  };
}
