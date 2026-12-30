import { CHANGES_PANEL_STRINGS } from "./changes-panel-strings";
import { CONTEXT_STRINGS } from "./context-strings";
import { EXPLORER_STRINGS } from "./explorer-strings";
import { FILE_VIEW_STRINGS } from "./file-view-strings";
import { MCP_STRINGS } from "./mcp-strings";
import { OUTSIDE_STRINGS } from "./outside-strings";
import { PREVIEWS_STRINGS } from "./previews-strings";
import { REWIND_STRINGS } from "./rewind-strings";

export { ChangesDock } from "./changes-dock";
export { ChangesPanel } from "./changes-panel";
export { ContextPanel } from "./context-panel";
export { FileMenu } from "./file-menu";
export { FileView } from "./file-view";
export { FormCard } from "./form-card";
export { McpDialog } from "./mcp-dialog";
export { ModePanel } from "./mode-panel";
export { OutsideCard, takeOutside } from "./outside-card";
export { PictureView } from "./picture-view";
export { PinnedPrompt } from "./pinned-prompt";
export { PreviewLinks } from "./previews";
export { RewindDialog } from "./rewind-dialog";
export { sidePort } from "./side-port";
export { TaskOutputView } from "./task-output";

export const PANEL_STRINGS = {
  en: {
    ...CONTEXT_STRINGS.en,
    ...MCP_STRINGS.en,
    ...REWIND_STRINGS.en,
    ...CHANGES_PANEL_STRINGS.en,
    ...EXPLORER_STRINGS.en,
    ...FILE_VIEW_STRINGS.en,
    ...OUTSIDE_STRINGS.en,
    ...PREVIEWS_STRINGS.en,
  },
  tr: {
    ...CONTEXT_STRINGS.tr,
    ...MCP_STRINGS.tr,
    ...REWIND_STRINGS.tr,
    ...CHANGES_PANEL_STRINGS.tr,
    ...EXPLORER_STRINGS.tr,
    ...FILE_VIEW_STRINGS.tr,
    ...OUTSIDE_STRINGS.tr,
    ...PREVIEWS_STRINGS.tr,
  },
} as const;
