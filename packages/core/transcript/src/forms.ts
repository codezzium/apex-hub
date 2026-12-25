export type FormValue = string | number | boolean | readonly string[];

export type FieldKind = "text" | "number" | "boolean" | "choice" | "choices";

export interface FormOption {
  readonly value: string;
  readonly label: string;
}

export interface FormField {
  readonly name: string;
  readonly title: string;
  readonly about: string;
  readonly kind: FieldKind;
  readonly whole: boolean;
  readonly required: boolean;
  readonly format: string | null;
  readonly least: number | null;
  readonly most: number | null;
  readonly options: readonly FormOption[];
  readonly start: FormValue | null;
}

export interface AskedForm {
  readonly server: string;
  readonly message: string;
  readonly page: boolean;
  readonly url: string | null;
  readonly fields: readonly FormField[];
}

export interface FieldFault {
  readonly why:
    | "missing"
    | "short"
    | "long"
    | "small"
    | "large"
    | "few"
    | "many"
    | "number"
    | "whole"
    | "format";
  readonly n?: number;
}

export const FORM_LIMITS = {
  fields: 50,
  options: 200,
  nameChars: 200,
  textChars: 20_000,
  messageChars: 5000,
} as const;

const READ_ENTRIES = 1000;
const MAIL_CHARS = 320;

const MAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Reflect.get(value, name) : undefined;

const shown = (value: unknown, limit: number): string =>
  typeof value === "string" ? value.slice(0, limit) : "";

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function optionsOf(schema: unknown): FormOption[] {
  const plain = fieldOf(schema, "enum");
  const named = fieldOf(schema, "oneOf") ?? fieldOf(schema, "anyOf");
  const names = fieldOf(schema, "enumNames");
  const raw = Array.isArray(plain)
    ? plain.map((value: unknown, index) => ({
        value,
        label: Array.isArray(names) ? names[index] : undefined,
      }))
    : Array.isArray(named)
      ? named.map((entry: unknown) => ({ value: fieldOf(entry, "const"), label: fieldOf(entry, "title") }))
      : [];
  const found = new Map<string, FormOption>();
  for (const { value, label } of raw.slice(0, FORM_LIMITS.options)) {
    if (typeof value === "string" && !found.has(value)) {
      const name = shown(label, FORM_LIMITS.messageChars).trim();
      found.set(value, { value, label: name === "" ? value : name });
    }
  }
  return [...found.values()];
}

function shapeOf(schema: unknown): Pick<FormField, "kind" | "whole" | "options" | "least" | "most"> | null {
  const type = fieldOf(schema, "type");
  const own = (kind: FieldKind, least: string, most: string, options: readonly FormOption[] = []) => ({
    kind,
    whole: type === "integer",
    options,
    least: count(fieldOf(schema, least)),
    most: count(fieldOf(schema, most)),
  });
  if (type === "number" || type === "integer") {
    return own("number", "minimum", "maximum");
  }
  if (type === "boolean") {
    return own("boolean", "", "");
  }
  if (type === "array") {
    const options = optionsOf(fieldOf(schema, "items"));
    return options.length === 0 ? null : own("choices", "minItems", "maxItems", options);
  }
  if (type !== "string") {
    return null;
  }
  const options = optionsOf(schema);
  return options.length === 0 ? own("text", "minLength", "maxLength") : own("choice", "", "", options);
}

function startOf(kind: FieldKind, options: readonly FormOption[], raw: unknown): FormValue | null {
  const listed = (value: unknown): value is string => options.some((option) => option.value === value);
  if (kind === "boolean") {
    return raw === true;
  }
  if (kind === "choices") {
    return Array.isArray(raw) ? raw.slice(0, READ_ENTRIES).filter(listed) : [];
  }
  if (kind === "choice") {
    return listed(raw) ? raw : null;
  }
  return typeof raw === "string" || (kind === "number" && typeof raw === "number") ? String(raw) : null;
}

function pageOf(url: string): string | null {
  const parsed = /^https?:\/\//i.test(url) && URL.canParse(url) ? new URL(url) : null;
  return parsed === null || parsed.username !== "" || parsed.password !== "" ? null : parsed.href;
}

export function formOf(input: unknown): AskedForm {
  const schema = fieldOf(input, "requested_schema");
  const properties = fieldOf(schema, "properties");
  const required = fieldOf(schema, "required");
  const needed = new Set<unknown>(Array.isArray(required) ? required.slice(0, READ_ENTRIES) : []);
  const order = fieldOf(input, "property_order");
  const listed = typeof properties === "object" && properties !== null ? properties : {};
  const known = Object.keys(listed).slice(0, READ_ENTRIES);
  const wanted: string[] = (Array.isArray(order) ? order.slice(0, READ_ENTRIES) : []).filter(
    (name: unknown) => typeof name === "string" && Object.hasOwn(listed, name),
  );
  const names = [...new Set([...wanted, ...known])];
  const fields = names.slice(0, FORM_LIMITS.fields).flatMap((name): FormField[] => {
    const entry = fieldOf(properties, name);
    const shape = shapeOf(entry);
    if (shape === null || name.length > FORM_LIMITS.nameChars) {
      return [];
    }
    const title = shown(fieldOf(entry, "title"), FORM_LIMITS.nameChars).trim();
    const format = fieldOf(entry, "format");
    return [
      {
        ...shape,
        name,
        title: title === "" ? name : title,
        about: shown(fieldOf(entry, "description"), FORM_LIMITS.messageChars),
        required: needed.has(name),
        format: typeof format === "string" ? format : null,
        start: startOf(shape.kind, shape.options, fieldOf(entry, "default")),
      },
    ];
  });
  const url = shown(fieldOf(input, "url"), FORM_LIMITS.messageChars);
  const page = fieldOf(input, "mode") === "url";
  return {
    server: shown(fieldOf(input, "mcp_server_name"), FORM_LIMITS.nameChars),
    message: shown(fieldOf(input, "message"), FORM_LIMITS.messageChars),
    page,
    url: page ? pageOf(url) : null,
    fields: page ? [] : fields,
  };
}

const isEmpty = (value: FormValue | undefined): boolean =>
  value === undefined ||
  (typeof value === "string" && value.trim() === "") ||
  (typeof value === "object" && value.length === 0);

function wrongFormat(format: string | null, text: string): boolean {
  if (format === "email") {
    return text.length > MAIL_CHARS || !MAIL.test(text);
  }
  if (format === "uri") {
    return !URL.canParse(text);
  }
  if (format === "date") {
    return !DAY.test(text) || Number.isNaN(Date.parse(text));
  }
  return format === "date-time" && Number.isNaN(Date.parse(text));
}

export function faultOf(field: FormField, value: FormValue | undefined): FieldFault | null {
  const { kind, least, most } = field;
  if (value === undefined || isEmpty(value)) {
    return field.required && kind !== "boolean" ? { why: "missing" } : null;
  }
  const outside = (size: number, below: FieldFault["why"], above: FieldFault["why"]): FieldFault | null =>
    least !== null && size < least
      ? { why: below, n: least }
      : most !== null && size > most
        ? { why: above, n: most }
        : null;
  if (kind === "boolean") {
    return typeof value === "boolean" ? null : { why: "format" };
  }
  if (kind === "number") {
    const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (!Number.isFinite(number)) {
      return { why: "number" };
    }
    return field.whole && !Number.isInteger(number) ? { why: "whole" } : outside(number, "small", "large");
  }
  const listed = (entry: string): boolean => field.options.some((option) => option.value === entry);
  if (kind === "choices") {
    return typeof value === "object" && value.length <= field.options.length && value.every(listed)
      ? outside(value.length, "few", "many")
      : { why: "format" };
  }
  if (typeof value !== "string" || (kind === "choice" && !listed(value))) {
    return { why: "format" };
  }
  if (kind === "choice") {
    return null;
  }
  if (value.length > FORM_LIMITS.textChars) {
    return { why: "long", n: FORM_LIMITS.textChars };
  }
  return (
    outside(value.length, "short", "long") ?? (wrongFormat(field.format, value) ? { why: "format" } : null)
  );
}

export function formContent(
  fields: readonly FormField[],
  values: Readonly<Record<string, FormValue>>,
): Record<string, FormValue> | null {
  const content: [string, FormValue][] = [];
  for (const field of fields) {
    const value = Object.hasOwn(values, field.name) ? values[field.name] : undefined;
    if (faultOf(field, value) !== null) {
      return null;
    }
    if (value === undefined || isEmpty(value)) {
      if (field.required && field.kind === "boolean") {
        content.push([field.name, false]);
      }
      continue;
    }
    if (field.kind === "number") {
      content.push([field.name, Number(value)]);
    } else if (field.format === "date-time" && typeof value === "string") {
      content.push([field.name, new Date(value).toISOString()]);
    } else {
      content.push([field.name, value]);
    }
  }
  return Object.fromEntries(content);
}
