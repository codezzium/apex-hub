import type { ChangedFile, ChangeState } from "@apex-hub/protocol";

export interface FolderRow {
  readonly kind: "folder";
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  readonly state: ChangeState;
  readonly open: boolean;
}

export interface FileRow {
  readonly kind: "file";
  readonly file: ChangedFile;
  readonly depth: number;
}

export type TreeRow = FolderRow | FileRow;

interface Folder {
  readonly folders: Map<string, Folder>;
  readonly files: ChangedFile[];
}

const byName = new Intl.Collator("en", { numeric: true });
export const LOUDEST: readonly ChangeState[] = ["conflict", "modified", "untracked"];

const emptyFolder = (): Folder => ({ folders: new Map(), files: [] });
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

export function tone(state: ChangeState): ChangeState {
  return state === "conflict" ? state : state === "added" || state === "untracked" ? "untracked" : "modified";
}

function* statesIn({ folders, files }: Folder): Generator<ChangeState> {
  for (const { state } of files) {
    yield tone(state);
  }
  for (const folder of folders.values()) {
    yield* statesIn(folder);
  }
}

function grown(files: readonly ChangedFile[]): Folder {
  const top = emptyFolder();
  for (const file of files) {
    let at = top;
    for (const part of file.path.split("/").slice(0, -1)) {
      const next = at.folders.get(part) ?? emptyFolder();
      at.folders.set(part, next);
      at = next;
    }
    at.files.push(file);
  }
  return top;
}

export function treeRows(
  files: readonly ChangedFile[],
  isClosed: (folder: string) => boolean,
): readonly TreeRow[] {
  const rows: TreeRow[] = [];
  const add = (folder: Folder, above: string, depth: number): void => {
    for (const [first, started] of [...folder.folders].sort(([a], [b]) => byName.compare(a, b))) {
      let name = first;
      let at = started;
      for (let [only] = at.folders; at.files.length === 0 && at.folders.size === 1; [only] = at.folders) {
        if (only === undefined) {
          break;
        }
        name = `${name}/${only[0]}`;
        at = only[1];
      }
      const path = `${above}${name}`;
      const states = new Set(statesIn(at));
      const open = !isClosed(path);
      const state = LOUDEST.find((loud) => states.has(loud)) ?? "modified";
      rows.push({ kind: "folder", path, name, depth, state, open });
      if (open) {
        add(at, `${path}/`, depth + 1);
      }
    }
    for (const file of folder.files.toSorted((a, b) => byName.compare(nameOf(a.path), nameOf(b.path)))) {
      rows.push({ kind: "file", file, depth });
    }
  };
  add(grown(files), "", 0);
  return rows;
}
