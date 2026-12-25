const TICK_MS = 500;
const TAIL_BYTES = 8192;
const BAR_SIGNS = 20;
const ESC = "\u001b";
const REWRITE = `\r${ESC}[K`;
const EXIT = "\n[exited with code 0]\n";

function lineOf(description: string, tick: number): string {
  const sign = tick % 3 === 0 ? `${ESC}[32m✓${ESC}[0m` : "·";
  return `${sign} ${description}, step ${tick}\n`;
}

function barOf(tick: number): string {
  const full = Math.min(BAR_SIGNS, tick);
  return `[${"#".repeat(full)}${".".repeat(BAR_SIGNS - full)}] ${Math.round((full / BAR_SIGNS) * 100)}%`;
}

export function fakeTaskOutput(
  description: string,
  startedAt: number,
  now: number,
  ended: boolean,
): { output: string; total_bytes: number; truncated: boolean } {
  const ticks = Math.max(0, Math.floor((now - startedAt) / TICK_MS));
  let written = "";
  for (let tick = 1; tick <= ticks; tick += 1) {
    written += `${tick === 1 ? "" : REWRITE}${lineOf(description, tick)}${barOf(tick)}`;
  }
  if (ended) {
    written += `${ticks === 0 ? "" : "\n"}${EXIT}`;
  }
  const bytes = Buffer.from(written);
  return {
    output: bytes.subarray(-TAIL_BYTES).toString("utf8"),
    total_bytes: bytes.length,
    truncated: bytes.length > TAIL_BYTES,
  };
}
