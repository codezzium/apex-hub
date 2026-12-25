import { useEffect, useRef, useState } from "react";

export function TitleEditor({
  value,
  label,
  className,
  onDone,
}: {
  readonly value: string;
  readonly label: string;
  readonly className: string;
  readonly onDone: (title: string | null) => void;
}) {
  const [text, setText] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const finish = (save: boolean): void => {
    if (!done.current) {
      done.current = true;
      onDone(save ? text.trim() : null);
    }
  };
  return (
    <input
      ref={input}
      className={className}
      aria-label={label}
      value={text}
      maxLength={200}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
    />
  );
}
