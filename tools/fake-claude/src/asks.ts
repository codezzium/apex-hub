export const FAKE_QUESTIONS = [
  {
    question: "Which colour should the save button have?",
    header: "Colour",
    options: [
      { label: "Blue (Recommended)", description: "Matches the other main buttons of the page." },
      { label: "Green", description: "Stands out, but is also used for finished jobs." },
      { label: "Keep it grey", description: "Nothing changes for the people who know the page." },
    ],
    multiSelect: false,
  },
  {
    question: "Which pages should get the new button?",
    header: "Pages",
    options: [
      { label: "Settings", description: "The page people save most often." },
      { label: "Profile", description: "Has two save buttons today." },
      { label: "Machines", description: "Only admins see this one." },
      { label: "Accounts", description: "Opens in a dialog." },
    ],
    multiSelect: true,
  },
] as const;

export const FAKE_PLAN_FILE = "/home/dev/.claude/plans/give-the-save-button-one-quiet-harbor.md";

export const FAKE_PLAN = `# One save button for every page

## Context
Three pages draw their own save button. They differ in colour, in size and in what they do while a save is running. The aim is **one shared button** with the same behaviour everywhere.

## Steps
1. Add \`SaveButton\` to \`packages/web/kit/src/save-button.tsx\` with the states below.
2. Replace the three local buttons in \`settings-page.tsx\`, \`profile-page.tsx\` and \`machines-page.tsx\`.
3. Remove the old styles from \`app.css\`.
4. Add tests for the keyboard and for a save that fails.

## States
| state | label | can be pressed |
| --- | --- | --- |
| idle | Save | yes |
| saving | Saving | no |
| saved | Saved | yes |
| failed | Try again | yes |

## Shape of the component
\`\`\`tsx
export function SaveButton({ state, onSave }: SaveButtonProps) {
  return (
    <button type="button" disabled={state === "saving"} onClick={onSave}>
      {LABELS[state]}
    </button>
  );
}
\`\`\`

## What stays the same
- The keyboard shortcut (\`Ctrl+S\`) keeps working on every page.
- The request to the hub does not change, so no migration is needed.
- Screen readers hear the label of the new state, as today.

## Risks
- The machines page saves two forms at once. The button waits for both of them and shows *failed* when one of them fails.
- The profile page has a second save button in a dialog. It moves to the shared button too, but its tests need a new selector.

## Checks
1. \`bun test packages/web/kit\`
2. \`bunx tsc -p tsconfig.web.json\`
3. Open the three pages in a browser, press the button with the keyboard, and stop the hub once while a save is running.
`;

export const FAKE_FORM = {
  mcp_server_name: "bookings",
  message: "Which table do you want for the team dinner?",
  mode: "form",
  requested_schema: {
    type: "object",
    required: ["name", "guests"],
    properties: {
      name: {
        type: "string",
        title: "Name",
        description: "The booking is made under this name",
        minLength: 2,
      },
      email: { type: "string", title: "Mail", format: "email" },
      guests: { type: "integer", title: "Guests", minimum: 1, maximum: 8, default: 2 },
      window: { type: "boolean", title: "At the window", default: true },
      room: { type: "string", title: "Room", enum: ["garden", "hall"], enumNames: ["Garden", "Hall"] },
      extras: {
        type: "array",
        title: "Extras",
        items: { type: "string", enum: ["cake", "music", "flowers"] },
      },
    },
  },
  property_order: ["name", "email", "guests", "window", "room", "extras"],
} as const;

const LONG_NAME = "a-name-without-any-space-that-goes-on-".repeat(5);

export const FAKE_LONG_FORM = {
  mcp_server_name: LONG_NAME.slice(0, 120),
  message: `${"This server explains at length what it needs. ".repeat(20)}\n\n${LONG_NAME}`,
  mode: "form",
  requested_schema: {
    type: "object",
    required: ["city"],
    properties: {
      city: {
        type: "string",
        title: `City ${LONG_NAME}`,
        description: "Pick one of many. ".repeat(12),
        enum: Array.from({ length: 60 }, (_, index) => (index === 3 ? LONG_NAME : `City ${index + 1}`)),
      },
      when: { type: "string", format: "date-time" },
      note: { type: "string" },
    },
  },
} as const;

export const FAKE_PAGE = {
  mcp_server_name: "bookings",
  message: "Sign in to see your bookings",
  mode: "url",
  url: "https://example.org/sign-in?from=bookings",
  elicitation_id: "el-1",
} as const;
