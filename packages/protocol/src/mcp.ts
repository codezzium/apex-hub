import { z } from "zod";

export const MCP_STATES = ["connected", "failed", "needs-auth", "pending", "disabled"] as const;
export type McpState = (typeof MCP_STATES)[number];

export const McpServerSchema = z.object({
  name: z.string().min(1).max(200),
  state: z.enum(MCP_STATES),
  scope: z.string().max(40).nullable(),
  tools: z.number().int().min(0).nullable(),
  error: z.string().max(400).nullable(),
});
export type McpServer = z.infer<typeof McpServerSchema>;

export const McpListSchema = z.object({ servers: z.array(McpServerSchema).max(100) });
export type McpList = z.infer<typeof McpListSchema>;

export const McpSignInSchema = z.object({
  url: z.string().min(1).max(4000),
  paste: z.boolean().default(true),
});
export type McpSignIn = z.infer<typeof McpSignInSchema>;
