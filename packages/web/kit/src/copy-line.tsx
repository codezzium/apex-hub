import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const COPIED_MS = 2000;

export function CopyLine({
  text,
  label,
  copiedLabel,
}: {
  readonly text: string;
  readonly label: string;
  readonly copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);
  const line = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const mark = (): void => {
    if (line.current !== null) {
      getSelection()?.selectAllChildren(line.current);
    }
  };
  const copy = (): void => {
    const writing = navigator.clipboard?.writeText(text);
    if (writing === undefined) {
      mark();
      return;
    }
    writing.then(() => setCopied(true), mark);
  };
  return (
    <div className="copy-line">
      <code ref={line}>{text}</code>
      <button type="button" className="btn btn-outline btn-xs" onClick={copy}>
        {copied ? <Check className="icon-xs" /> : <Copy className="icon-xs" />}
        {copied ? copiedLabel : label}
      </button>
    </div>
  );
}
