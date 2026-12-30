import type { ChangedFile, FilePatch, Repo, Workspace } from "@apex-hub/protocol";
import { type I18n, type Problem, problemText, useLater } from "@apex-hub/web-kit";
import { useCallback, useRef, useState } from "react";
import { loadIcons } from "./file-icons";

export interface AskedChange {
  readonly repo: string;
  readonly commit?: string;
  readonly path: string;
  readonly from: string | null;
  readonly whole: boolean;
}

export interface WorktreePort {
  list(): Promise<Workspace>;
  patch(asked: AskedChange): Promise<FilePatch>;
}

export type Numbers = Pick<ChangedFile, "added" | "removed">;
export type OnRead = (tree: Workspace, repo: string, path: string, numbers: Numbers) => void;
export type NumbersOf = (repo: string, file: ChangedFile) => Numbers;

export interface TreeReading {
  readonly tree: Workspace | null;
  readonly numbersOf: NumbersOf;
  readonly onRead: OnRead;
  readonly problem: Problem | null;
  readonly busy: boolean;
  readonly answered: boolean;
  readonly slow: boolean;
  readonly load: () => Promise<Workspace | null>;
  readonly wait: (keepProblem?: boolean) => void;
}

interface Counted {
  readonly tree: Workspace | null;
  readonly byFile: ReadonlyMap<string, Numbers>;
}

const NOTHING_READ: Counted = { tree: null, byFile: new Map() };

export const fileKey = (repo: string, path: string): string => `${repo}\0${path}`;

export const soleRepo = ({ repos }: Workspace): Repo | null =>
  repos.length === 1 && repos[0]?.name === "" ? repos[0] : null;

export function useTree(i18n: I18n, port: WorktreePort, kept: Workspace | null = null): TreeReading {
  const [list, setList] = useState(kept);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(true);
  const [answered, setAnswered] = useState(kept !== null);
  const [counted, setCounted] = useState(NOTHING_READ);
  const onRead = useCallback<OnRead>((of, repo, path, numbers) => {
    setCounted((last) => ({
      tree: of,
      byFile: new Map(last.tree === of ? last.byFile : []).set(fileKey(repo, path), numbers),
    }));
  }, []);
  const slow = useLater(!answered);
  const latest = useRef(port);
  latest.current = port;
  const load = useCallback((): Promise<Workspace | null> => {
    const done = (next: Workspace | null, why: Problem | null): Workspace | null => {
      if (latest.current !== port) {
        return null;
      }
      setList((last) => next ?? last);
      setProblem(why);
      setBusy(false);
      setAnswered(true);
      return next;
    };
    const listed = Promise.all([port.list(), loadIcons()]).then(([next]) => next);
    return listed.then(
      (next) => done(next, null),
      (error: unknown) => done(null, problemText(i18n, error)),
    );
  }, [i18n, port]);
  const wait = useCallback((keepProblem = false): void => {
    setBusy(true);
    if (!keepProblem) {
      setProblem(null);
    }
  }, []);
  const tree = slow ? null : list;
  const numbersOf = useCallback<NumbersOf>(
    (repo, file) =>
      (counted.tree === tree ? counted.byFile.get(fileKey(repo, file.path)) : undefined) ?? file,
    [tree, counted],
  );
  return { tree, numbersOf, onRead, problem: slow ? null : problem, busy, answered, slow, load, wait };
}
