export type SidebarStatus =
  | "ready"
  | "busy"
  | "background"
  | "waiting"
  | "limited"
  | "stopped"
  | "failed"
  | "offline"
  | "held";

export type Pin = "all" | "folder";

export interface QuickQuestion {
  readonly requestId: string;
  readonly question: string;
  readonly choices: readonly string[];
}

export interface SidebarSession {
  readonly id: string;
  readonly title: string;
  readonly gist: string;
  readonly status: SidebarStatus;
  readonly unread: boolean;
  readonly settling?: boolean;
  readonly looping: boolean;
  readonly updatedAt: number;
  readonly createdAt: number;
  readonly archived: boolean;
  readonly pin: Pin | null;
  readonly machine: string;
  readonly cwd: string;
  readonly grantId: string | null;
  readonly ask?: QuickQuestion;
}

const WORKING: ReadonlySet<SidebarStatus> = new Set(["busy", "background"]);
export const RESTING: ReadonlySet<SidebarStatus> = new Set(["ready", "stopped", "failed"]);

export const isWorking = (session: Pick<SidebarSession, "status">): boolean => WORKING.has(session.status);

export const isDone = (session: Pick<SidebarSession, "status" | "unread">): boolean =>
  session.unread && RESTING.has(session.status);

export const tellsDone = (session: SidebarSession, attended: ReadonlySet<string>): boolean =>
  isDone(session) && session.settling !== true && !attended.has(session.id);
