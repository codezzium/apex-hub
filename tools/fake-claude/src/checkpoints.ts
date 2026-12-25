import type { FakeEdit } from "./edits";

export interface FakeChange {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

export type FakeRewind =
  | {
      readonly canRewind: true;
      readonly filesChanged: readonly string[];
      readonly insertions: number;
      readonly deletions: number;
    }
  | { readonly canRewind: true; readonly skippedLinks: number }
  | { readonly canRewind: false; readonly error: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function patchLines(patch: unknown): readonly string[] {
  const hunks: readonly unknown[] = Array.isArray(patch) ? patch : [];
  return hunks.flatMap((hunk) => {
    const lines: unknown = isObject(hunk) ? hunk.lines : null;
    return Array.isArray(lines) ? lines.filter((line) => typeof line === "string") : [];
  });
}

export function changeOf({ outcome }: FakeEdit): FakeChange | null {
  if (typeof outcome === "string" || typeof outcome.filePath !== "string") {
    return null;
  }
  const { filePath: path, content, structuredPatch } = outcome;
  const lines = patchLines(structuredPatch);
  if (lines.length === 0) {
    return {
      path,
      added: typeof content === "string" ? content.trimEnd().split("\n").length : 0,
      removed: 0,
    };
  }
  const starting = (sign: string): number => lines.filter((line) => line.startsWith(sign)).length;
  return { path, added: starting("+"), removed: starting("-") };
}

function wayBack(now: readonly FakeChange[], then: readonly FakeChange[]): FakeRewind {
  const apart = now.findIndex((change, at) => change !== then[at]);
  const common = apart === -1 ? now.length : apart;
  const steps = [
    ...then
      .slice(common)
      .reverse()
      .map(({ path, added, removed }) => ({ path, added: removed, removed: added })),
    ...now.slice(common),
  ];
  const files = new Map<string, { readonly fresh: number; readonly gone: number }>();
  for (const { path, added, removed } of steps) {
    const { fresh, gone } = files.get(path) ?? { fresh: 0, gone: 0 };
    const taken = Math.min(removed, fresh);
    files.set(path, { fresh: fresh - taken + added, gone: gone + removed - taken });
  }
  const changed = [...files].filter(([, { fresh, gone }]) => fresh + gone > 0);
  return {
    canRewind: true,
    filesChanged: changed.map(([path]) => path),
    insertions: changed.reduce((sum, [, { gone }]) => sum + gone, 0),
    deletions: changed.reduce((sum, [, { fresh }]) => sum + fresh, 0),
  };
}

export class FakeCheckpoints {
  private readonly saved = new Map<string, readonly FakeChange[]>();
  private changes: readonly FakeChange[] = [];

  before(messageId: string): void {
    this.saved.set(messageId, this.changes);
  }

  changed(path: string, added: number, removed: number): void {
    this.changes = [...this.changes, { path, added, removed }];
  }

  rewind(messageId: string, dryRun: boolean): FakeRewind {
    const then = this.saved.get(messageId);
    if (then === undefined) {
      return { canRewind: false, error: "No file checkpoint found for this message." };
    }
    if (dryRun) {
      return wayBack(this.changes, then);
    }
    this.changes = then;
    return { canRewind: true, skippedLinks: 0 };
  }
}
