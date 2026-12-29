import { MOST_SENT, SEND_FILES, unixPath } from "@apex-hub/core-transcript";
import { HubError, MACHINE_PATH_CHARS } from "@apex-hub/protocol";
import type { HubTool, ToolPlace } from "@apex-hub/server-runs";
import { z } from "zod";

const DESCRIPTION = `Shows files from this machine to the user in the chat, each by its name. The user opens a file with one click (pictures, video, sound, PDF, Markdown, code and text show in the hub's own viewer) and can download it.

Use it when the file itself is what the user should see or keep: a picture, screenshot, chart, video, report or export you made, or a file they asked for. Do not use it for source files you only edited. The files must already exist on this machine; give full paths.`;

const Path = z.string().trim().min(1).max(MACHINE_PATH_CHARS);
const Input = z.object({
  files: z.union([z.array(Path).min(1).max(MOST_SENT), Path.transform((path) => [path])]),
});

const UNUSABLE: ReadonlySet<string> = new Set([
  "file_not_there",
  "file_several",
  "file_is_folder",
  "file_not_plain",
  "file_denied",
]);

export function sendTool(check: (place: ToolPlace, path: string) => Promise<void>): HubTool {
  const troubleWith = async (place: ToolPlace, path: string): Promise<string[]> => {
    try {
      await check(place, unixPath(path));
      return [];
    } catch (error) {
      return error instanceof HubError && UNUSABLE.has(error.detail?.problem ?? "") ? [error.message] : [];
    }
  };
  return {
    name: SEND_FILES,
    title: "Send",
    description: DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: MOST_SENT,
          description: "Full paths of the files, also for a single one.",
        },
        caption: {
          type: "string",
          description: "One short line about the files, in the language of the user.",
        },
      },
      required: ["files"],
      additionalProperties: false,
    },
    async call(place, input) {
      const asked = Input.safeParse(input);
      if (!asked.success) {
        return {
          text: `Nothing was shown: "files" must list 1 to ${MOST_SENT} paths.`,
          isError: true,
        };
      }
      const { files } = asked.data;
      const troubles = (await Promise.all(files.map((path) => troubleWith(place, path)))).flat();
      return troubles.length > 0
        ? { text: `Nothing was shown: ${troubles.join("; ")}`, isError: true }
        : { text: `${files.length} ${files.length === 1 ? "file" : "files"} shown to the user.` };
    },
  };
}
