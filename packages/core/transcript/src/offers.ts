import type { PlanMode } from "@apex-hub/protocol";

export const OFFER_PLACES = ["session", "localSettings", "projectSettings", "userSettings"] as const;
export type OfferPlace = (typeof OFFER_PLACES)[number];

export type PermissionUpdate =
  | {
      readonly type: "addRules";
      readonly rules: readonly { readonly toolName: string; readonly ruleContent?: string }[];
      readonly behavior: "allow";
      readonly destination: OfferPlace;
    }
  | { readonly type: "setMode"; readonly mode: PlanMode; readonly destination: OfferPlace }
  | {
      readonly type: "addDirectories";
      readonly directories: readonly string[];
      readonly destination: OfferPlace;
    };

export type PermissionOffer =
  | { readonly type: "rule"; readonly text: string; readonly place: OfferPlace }
  | { readonly type: "tool"; readonly text: string; readonly place: OfferPlace }
  | { readonly type: "folder"; readonly text: string; readonly place: OfferPlace }
  | { readonly type: "edits"; readonly place: OfferPlace };

const MOST_OFFERS = 20;
const LONGEST_OFFER = 400;
const HIDDEN_SIGNS = /[^\P{Cc}\n\t]|[\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPlain = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value.length <= LONGEST_OFFER && !HIDDEN_SIGNS.test(value);

function rulesOf(raw: unknown): { toolName: string; ruleContent?: string }[] | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    return null;
  }
  const rules: { toolName: string; ruleContent?: string }[] = [];
  for (const rule of raw) {
    const toolName: unknown = isObject(rule) ? Reflect.get(rule, "toolName") : null;
    const ruleContent: unknown = isObject(rule) ? Reflect.get(rule, "ruleContent") : null;
    if (!isPlain(toolName) || (ruleContent !== undefined && !isPlain(ruleContent))) {
      return null;
    }
    rules.push(ruleContent === undefined ? { toolName } : { toolName, ruleContent });
  }
  return rules;
}

function updateOf(raw: unknown): PermissionUpdate | null {
  if (!isObject(raw)) {
    return null;
  }
  const destination = OFFER_PLACES.find((place) => place === Reflect.get(raw, "destination"));
  if (destination === undefined) {
    return null;
  }
  const type: unknown = Reflect.get(raw, "type");
  if (type === "setMode") {
    return Reflect.get(raw, "mode") === "acceptEdits" ? { type, mode: "acceptEdits", destination } : null;
  }
  if (type === "addRules") {
    const rules = rulesOf(Reflect.get(raw, "rules"));
    return rules === null || Reflect.get(raw, "behavior") !== "allow"
      ? null
      : { type, rules, behavior: "allow", destination };
  }
  const directories: unknown = Reflect.get(raw, "directories");
  return type === "addDirectories" &&
    Array.isArray(directories) &&
    directories.length > 0 &&
    directories.every(isPlain)
    ? { type, directories, destination }
    : null;
}

const NO_UPDATES: readonly PermissionUpdate[] = [];

export function suggestedUpdates(request: unknown): readonly PermissionUpdate[] {
  if (
    !isObject(request) ||
    Reflect.get(request, "suppress_always_allow_rule") === true ||
    Reflect.get(request, "auto_mode_unchecked") === true ||
    Reflect.get(request, "requires_user_interaction") === true ||
    Reflect.get(request, "matched_ask_rule") !== undefined
  ) {
    return NO_UPDATES;
  }
  const raw: unknown = Reflect.get(request, "permission_suggestions");
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MOST_OFFERS) {
    return NO_UPDATES;
  }
  const updates = raw.map(updateOf);
  return updates.every((update) => update !== null) && offersOf(updates).length <= MOST_OFFERS
    ? updates
    : NO_UPDATES;
}

const WHOLE_TOOL: ReadonlySet<string | undefined> = new Set([undefined, "*", ":*"]);

export function offersOf(updates: readonly PermissionUpdate[]): PermissionOffer[] {
  return updates.flatMap((update): PermissionOffer[] => {
    const place = update.destination;
    if (update.type === "setMode") {
      return [{ type: "edits", place }];
    }
    if (update.type === "addDirectories") {
      return update.directories.map((text) => ({ type: "folder", text, place }));
    }
    return update.rules.map(({ toolName, ruleContent }) =>
      WHOLE_TOOL.has(ruleContent)
        ? { type: "tool", text: toolName, place }
        : {
            type: "rule",
            text: toolName === "Bash" ? `${ruleContent}` : `${toolName}(${ruleContent})`,
            place,
          },
    );
  });
}
