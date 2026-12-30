import type { ChangeState, Workspace } from "@apex-hub/protocol";
import type { Listing } from "@apex-hub/protocol/explorer";
import type { PickedFile } from "./diff-view";
import { LOUDEST, tone } from "./file-tree";

export interface ChangeMarks {
  readonly files: ReadonlyMap<string, ChangeState>;
  readonly folders: ReadonlyMap<string, ChangeState>;
}

export interface ListRow {
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  readonly kind: "folder" | "file" | "other";
  readonly open: boolean;
  readonly link: boolean;
  readonly ignored: boolean;
  readonly state: ChangeState | null;
}

export interface NoteRow {
  readonly path: string;
  readonly depth: number;
  readonly kind: "empty" | "denied" | "more";
  readonly count: number;
}

const NO_MARKS: ChangeMarks = { files: new Map(), folders: new Map() };

const placed = (repo: string, path: string): string => (repo === "" ? path : `${repo}/${path}`);
const louder = (a: ChangeState | undefined, b: ChangeState): ChangeState =>
  LOUDEST.find((loud) => loud === a || loud === b) ?? b;

export function marksIn(tree: Workspace | null): ChangeMarks {
  if (tree === null) {
    return NO_MARKS;
  }
  const files = new Map<string, ChangeState>();
  const folders = new Map<string, ChangeState>();
  for (const repo of tree.repos) {
    for (const file of repo.files) {
      const path = placed(repo.name, file.path);
      files.set(path, file.state);
      const heard = tone(file.state);
      for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
        const folder = path.slice(0, end);
        folders.set(folder, louder(folders.get(folder), heard));
      }
    }
  }
  return { files, folders };
}

export function changeAt(tree: Workspace | null, path: string): PickedFile | null {
  for (const repo of tree?.repos ?? []) {
    const file = repo.files.find((one) => placed(repo.name, one.path) === path);
    if (file !== undefined) {
      return { repo: repo.name, file };
    }
  }
  return null;
}

export const pathOf = ({ repo, file }: PickedFile): string => placed(repo, file.path);

export function openFolders(
  listings: ReadonlyMap<string, Listing>,
  open: ReadonlySet<string>,
): readonly string[] {
  const seen: string[] = [];
  const add = (folder: string): void => {
    seen.push(folder);
    for (const { name, kind } of listings.get(folder)?.entries ?? []) {
      const path = placed(folder, name);
      if (kind === "folder" && open.has(path)) {
        add(path);
      }
    }
  };
  add("");
  return seen;
}

export function listRows(
  listings: ReadonlyMap<string, Listing>,
  open: ReadonlySet<string>,
  marks: ChangeMarks,
): readonly (ListRow | NoteRow)[] {
  const rows: (ListRow | NoteRow)[] = [];
  const add = (folder: string, depth: number): void => {
    const listing = listings.get(folder);
    if (listing === undefined) {
      return;
    }
    const { entries, state, more } = listing;
    for (const { name, kind, link, ignored } of entries) {
      const path = placed(folder, name);
      const isOpen = kind === "folder" && open.has(path) && listings.has(path);
      const mark = (kind === "folder" ? marks.folders : marks.files).get(path) ?? null;
      rows.push({ path, name, depth, kind, link, ignored, open: isOpen, state: mark });
      if (isOpen) {
        add(path, depth + 1);
      }
    }
    const note = state === "denied" ? "denied" : more > 0 ? "more" : entries.length === 0 ? "empty" : null;
    if (note !== null) {
      rows.push({ path: folder, depth, kind: note, count: more });
    }
  };
  add("", 0);
  return rows;
}
