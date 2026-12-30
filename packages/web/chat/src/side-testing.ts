import type { SidePort } from "./side-port";

const never = (): Promise<never> => new Promise(() => undefined);

export function sidePortOf(parts: Partial<SidePort>): SidePort {
  return {
    list: never,
    patch: never,
    listing: never,
    commits: never,
    commit: never,
    look: never,
    offer: never,
    ...parts,
  };
}
