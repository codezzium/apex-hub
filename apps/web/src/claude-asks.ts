import {
  FileMatchesSchema,
  FilePatchSchema,
  type MachineFile,
  MachineFileSchema,
  type MachineFileView,
  MachineFileViewSchema,
  McpListSchema,
  McpSignInSchema,
  type PromptAbove,
  PromptAboveSchema,
  RewindSchema,
  TaskOutputSchema,
  WorkspaceSchema,
} from "@apex-hub/protocol";
import type { McpPort, MentionPort, RewindPort, TaskOutputPort, WorktreePort } from "@apex-hub/web-chat";
import type { SyncClient } from "@apex-hub/web-sync";

export interface ClaudeAsks extends MentionPort, TaskOutputPort {
  mcp(sessionId: string): McpPort;
  rewind(sessionId: string, messageId: string): RewindPort;
  worktree(sessionId: string): WorktreePort;
  look(sessionId: string, path: string, beside?: string): Promise<MachineFileView>;
  offer(sessionId: string, path: string, beside?: string): Promise<MachineFile>;
  promptAbove(sessionId: string, before: number): Promise<PromptAbove>;
  preview(op: string, args: object, change?: boolean): Promise<unknown>;
}

export function claudeAsks(sync: Pick<SyncClient, "request">, newId: () => string): ClaudeAsks {
  const ask = (op: string, args: object): Promise<unknown> =>
    sync.request(`sessions.${op}`, args, { resend: true });
  const file = (op: string, sessionId: string, path: string, beside?: string): Promise<unknown> =>
    sync.request(`files.${op}`, { sessionId, path, beside }, { resend: true });
  const act = (op: string, args: object): Promise<unknown> =>
    sync.request(`sessions.${op}`, args, { opId: newId() });
  return {
    async files(sessionId, query) {
      return FileMatchesSchema.parse(await ask("files", { sessionId, query })).paths;
    },
    async output(sessionId, taskId) {
      return TaskOutputSchema.parse(await ask("taskOutput", { sessionId, taskId }));
    },
    mcp: (sessionId) => ({
      list: async () => McpListSchema.parse(await ask("mcp", { sessionId })),
      reconnect: async (server) => McpListSchema.parse(await act("mcpReconnect", { sessionId, server })),
      toggle: async (server, on) => McpListSchema.parse(await act("mcpToggle", { sessionId, server, on })),
      signIn: async (server) => McpSignInSchema.parse(await act("mcpSignIn", { sessionId, server })),
      signInDone: async (server, address) =>
        McpListSchema.parse(await act("mcpSignInDone", { sessionId, server, address })),
    }),
    rewind: (sessionId, messageId) => ({
      preview: async () => RewindSchema.parse(await ask("rewindPreview", { sessionId, messageId })),
      rewind: async (mark) => RewindSchema.parse(await act("rewind", { sessionId, messageId, mark })),
    }),
    worktree: (sessionId) => ({
      list: async () => WorkspaceSchema.parse(await ask("worktree", { sessionId })),
      patch: async (asked) => FilePatchSchema.parse(await ask("patch", { sessionId, ...asked })),
    }),
    promptAbove: async (sessionId, before) =>
      PromptAboveSchema.parse(await ask("promptAbove", { sessionId, before })).prompt,
    preview: (op, args, change) =>
      sync.request(`previews.${op}`, args, change === true ? { opId: newId() } : { resend: true }),
    look: async (sessionId, path, beside) =>
      MachineFileViewSchema.parse(await file("look", sessionId, path, beside)),
    offer: async (sessionId, path, beside) =>
      MachineFileSchema.parse(await file("offer", sessionId, path, beside)),
  };
}
