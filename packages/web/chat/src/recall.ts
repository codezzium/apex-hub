export interface Recalled {
  readonly at: number;
  readonly text: string;
}

export function recall(
  said: readonly string[],
  now: string,
  last: Recalled | null,
  step: -1 | 1,
): Recalled | null {
  const from = last !== null && last.text === now ? last.at : now === "" && step === -1 ? said.length : null;
  if (from === null) {
    return null;
  }
  for (let at = from + step; at >= 0 && at < said.length; at += step) {
    const text = said[at] ?? "";
    if (text.trim() !== "" && text !== now) {
      return { at, text };
    }
  }
  return step === 1 ? { at: said.length, text: "" } : null;
}
