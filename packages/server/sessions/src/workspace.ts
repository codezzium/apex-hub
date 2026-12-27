import type { FoundRepos } from "@apex-hub/machine-scripts";
import { HubError, type Repo, type Workspace, type Worktree } from "@apex-hub/protocol";

const REPOS_AT_ONCE = 4;
const OF_ONE_REPO: ReadonlySet<string> = new Set(["folder_gone", "git_owner", "git_slow", "no_worktree"]);
const UNREAD = { branch: null, files: [], more: 0, inner: [] };

export interface WorkspaceReader {
  repos(): Promise<FoundRepos>;
  tree(name: string): Promise<Worktree>;
}

function named(name: string, { git, ...tree }: Worktree): Repo | null {
  return git ? { ...tree, name, problem: null } : null;
}

export async function readWorkspace(folder: string, read: WorkspaceReader): Promise<Workspace> {
  const repoOf = async (name: string): Promise<Repo | HubError | null> => {
    try {
      return named(name, await read.tree(name));
    } catch (error) {
      if (error instanceof HubError && OF_ONE_REPO.has(error.detail?.problem ?? "")) {
        return error;
      }
      throw error;
    }
  };
  const [top, { names, more }] = await Promise.all([repoOf(""), read.repos()]);
  if (top instanceof HubError && names.length === 0) {
    throw top;
  }
  const below: (Repo | HubError | null)[] = names.map(() => null);
  const waiting = [...names.entries()];
  const work = async (): Promise<void> => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      const [at, name] = next;
      below[at] = await repoOf(name);
    }
  };
  await Promise.all(Array.from({ length: REPOS_AT_ONCE }, work));
  const repos = [top, ...below].flatMap((repo, at): Repo[] => {
    const name = names[at - 1] ?? "";
    if (repo instanceof HubError) {
      return [{ ...UNREAD, name, problem: repo.detail ?? null }];
    }
    return repo === null
      ? []
      : [{ ...repo, inner: repo.inner.filter((path) => at > 0 || !names.includes(path)) }];
  });
  return { folder, repos, more };
}
