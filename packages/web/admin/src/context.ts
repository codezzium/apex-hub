import type { HostTask } from "@apex-hub/protocol";
import type { I18n, TellFailure } from "@apex-hub/web-kit";
import type { AdminApi, LogInfo, OverviewInfo, UpdatesInfo } from "./api";
import type { NoteAction, Placed } from "./status";

export interface Confirming {
  readonly key: string;
  readonly done: string;
  readonly title: string;
  readonly body: string;
  readonly expected: string | null;
  readonly run: (typed: string | undefined) => Promise<readonly string[]>;
  readonly keyStays: boolean;
  readonly after?: string;
}

export type Open =
  | { readonly kind: "pool"; readonly id: string }
  | { readonly kind: "make"; readonly hostId: string | null; readonly forWhom: string | null }
  | { readonly kind: "host"; readonly id: string; readonly task: HostTask; readonly follow: boolean }
  | { readonly kind: "notes"; readonly id: string }
  | { readonly kind: "person" }
  | { readonly kind: "link"; readonly name: string; readonly token: string }
  | { readonly kind: "confirm"; readonly ask: Confirming };

export interface AdminContext {
  readonly i18n: I18n;
  readonly api: AdminApi;
  readonly meId: string;
  readonly overview: OverviewInfo;
  readonly all: readonly Placed[];
  readonly updates: UpdatesInfo | null;
  readonly log: readonly LogInfo[];
  readonly refreshing: ReadonlySet<string>;
  readonly removing: ReadonlySet<string>;
  readonly reload: () => void;
  readonly fail: TellFailure;
  readonly open: (next: Open) => void;
  readonly act: (machineId: string, action: NoteAction) => void;
  readonly refresh: (machineId: string) => void;
}
