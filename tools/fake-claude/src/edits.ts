type Json = Record<string, unknown>;

interface Hunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly string[];
}

export interface FakeEdit {
  readonly tool: "Edit" | "Write";
  readonly input: Json;
  readonly content: string;
  readonly outcome: Json | string;
}

const ROOT = "/home/dev/projects/shop";
const LONG =
  '  const label = [name, count, price, "shipped from the warehouse in the evening"].join(" · "); // <b class="wide">kept on one line on purpose</b>';

const HEAD = ["import { round } from './money';", "", "export function total(items) {"];
const TAIL = ["  return round(sum);", "}", ""];

function hunk(
  start: number,
  before: readonly string[],
  after: readonly string[],
  head: readonly string[] = HEAD,
  tail: readonly string[] = TAIL,
): Hunk {
  const lines = [
    ...head.map((line) => ` ${line}`),
    ...before.map((line) => `-${line}`),
    ...after.map((line) => `+${line}`),
    ...tail.map((line) => ` ${line}`),
  ];
  const kept = head.length + tail.length;
  return {
    oldStart: start,
    oldLines: kept + before.length,
    newStart: start,
    newLines: kept + after.length,
    lines,
  };
}

function edited(count: number): FakeEdit {
  const filePath = `${ROOT}/src/cart/total.ts`;
  const before = ["  let sum = 0;"];
  const after = Array.from({ length: count }, (_, index) =>
    index === 1 ? LONG : `  const part${index} = items[${index}].price * items[${index}].count;`,
  );
  const input = {
    file_path: filePath,
    old_string: [...HEAD, ...before].join("\n"),
    new_string: [...HEAD, ...after].join("\n"),
    replace_all: false,
  };
  return {
    tool: "Edit",
    input,
    content: `The file ${filePath} has been updated successfully.`,
    outcome: {
      filePath,
      oldString: input.old_string,
      newString: input.new_string,
      originalFile: [...HEAD, ...before, ...TAIL].join("\n"),
      structuredPatch: [hunk(98, before, after)],
      userModified: false,
      replaceAll: false,
    },
  };
}

function rewritten(): FakeEdit {
  const filePath = `${ROOT}/README.md`;
  const first = hunk(
    1,
    ["# shop"],
    ["# Shop", "", "The web shop and its warehouse page."],
    [],
    ["", "## Parts", ""],
  );
  const second = hunk(
    41,
    ["Run `npm start`."],
    ["Run `bun run dev`."],
    ["", "## Start", ""],
    ["", "Then open the page it prints.", ""],
  );
  const content = [first, second]
    .flatMap((part) => part.lines.filter((line) => !line.startsWith("-")).map((line) => line.slice(1)))
    .join("\n");
  return {
    tool: "Write",
    input: { file_path: filePath, content },
    content: `The file ${filePath} has been updated successfully.`,
    outcome: {
      type: "update",
      filePath,
      content,
      originalFile: "# shop\n",
      structuredPatch: [first, { ...second, newStart: 43 }],
      userModified: false,
    },
  };
}

function created(count: number): FakeEdit {
  const filePath = `${ROOT}/src/cart/names.ts`;
  const content = `${Array.from({ length: count }, (_, index) => `export const NAME_${index + 1} = "name ${index + 1}";`).join("\n")}\n`;
  return {
    tool: "Write",
    input: { file_path: filePath, content },
    content: `File created successfully at: ${filePath}`,
    outcome: {
      type: "create",
      filePath,
      content,
      originalFile: null,
      structuredPatch: [],
      userModified: false,
    },
  };
}

function failed(): FakeEdit {
  return {
    tool: "Edit",
    input: {
      file_path: `${ROOT}/src/cart/total.ts`,
      old_string: "  let amount = 0;",
      new_string: "  let amount = 1;",
      replace_all: false,
    },
    content:
      "<tool_use_error>String to replace not found in file.\nString:   let amount = 0;</tool_use_error>",
    outcome: "Error: String to replace not found in file.\nString:   let amount = 0;",
  };
}

export function fakeEdit(command: string, argument: string): FakeEdit | null {
  const count = Math.min(5000, Math.max(0, Number(argument) || 0));
  switch (command) {
    case "edit":
      return edited(count || 3);
    case "rewrite":
      return rewritten();
    case "newfile":
      return created(count || 5);
    case "badedit":
      return failed();
    default:
      return null;
  }
}
