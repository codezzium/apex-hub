import { CHANGES_PANEL_STRINGS } from "./changes-panel-strings";
import { CONTEXT_STRINGS } from "./context-strings";
import { FILE_VIEW_STRINGS } from "./file-view-strings";
import { MCP_STRINGS } from "./mcp-strings";
import { REWIND_STRINGS } from "./rewind-strings";

export { ChangesPanel } from "./changes-panel";
export { ContextPanel } from "./context-panel";
export { FileView } from "./file-view";
export { McpDialog } from "./mcp-dialog";
export { RewindDialog } from "./rewind-dialog";

export const PANEL_STRINGS = {
  en: {
    ...CONTEXT_STRINGS.en,
    ...MCP_STRINGS.en,
    ...REWIND_STRINGS.en,
    ...CHANGES_PANEL_STRINGS.en,
    ...FILE_VIEW_STRINGS.en,
  },
  tr: {
    ...CONTEXT_STRINGS.tr,
    ...MCP_STRINGS.tr,
    ...REWIND_STRINGS.tr,
    ...CHANGES_PANEL_STRINGS.tr,
    ...FILE_VIEW_STRINGS.tr,
  },
} as const;
