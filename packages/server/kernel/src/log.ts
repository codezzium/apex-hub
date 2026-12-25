export type LogLevel = "info" | "warn" | "error";
export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

export interface LogEntry {
  readonly level: LogLevel;
  readonly message: string;
  readonly fields: LogFields;
}

const SECRET_PATTERNS: readonly RegExp[] = [/sk-ant-[A-Za-z0-9_-]+/g];

export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, "sk-ant-***");
  }
  return out;
}

function errorFields(value: unknown): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  return value;
}

function render(level: LogLevel, message: string, fields: LogFields, time: number): string {
  const line = JSON.stringify(
    { time: new Date(time).toISOString(), level, message, ...fields },
    (_key, value) => errorFields(value),
  );
  return redactSecrets(line);
}

export function jsonLogger(
  write: (line: string) => void = (line) => console.log(line),
  base: LogFields = {},
  now: () => number = Date.now,
): Logger {
  const emit = (level: LogLevel, message: string, fields?: LogFields): void => {
    write(render(level, message, { ...base, ...fields }, now()));
  };
  return {
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    child: (fields) => jsonLogger(write, { ...base, ...fields }, now),
  };
}

export interface MemoryLogger extends Logger {
  readonly entries: LogEntry[];
}

export function memoryLogger(entries: LogEntry[] = [], base: LogFields = {}): MemoryLogger {
  const emit = (level: LogLevel, message: string, fields?: LogFields): void => {
    const merged = { ...base, ...fields };
    const safe = JSON.parse(
      redactSecrets(JSON.stringify(merged, (_key, value) => errorFields(value)) ?? "{}"),
    );
    entries.push({ level, message: redactSecrets(message), fields: safe });
  };
  return {
    entries,
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    child: (fields) => memoryLogger(entries, { ...base, ...fields }),
  };
}
