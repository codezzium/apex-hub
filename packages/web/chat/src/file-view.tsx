import type { FileRef } from "@apex-hub/core-transcript";
import { LOOK_BYTES, type MachineFileView, machineFilePath } from "@apex-hub/protocol";
import {
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  Radio,
  RadioGroup,
  Tip,
  useLater,
  WaitIcon,
} from "@apex-hub/web-kit";
import { Copy, Download, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { copyPath, fileName, useFileClicks } from "./file-links";
import { fileSize } from "./files";
import { Markdown } from "./markdown";

export interface MachineFilePort {
  look(path: string): Promise<MachineFileView>;
  download(path: string): Promise<void>;
}

const MARKDOWN = /\.(?:md|mdx|markdown)$/i;

interface Opened {
  readonly view: MachineFileView;
  readonly line: number | null;
}

type Way = "read" | "source";

const WRAPPED_LINES = 9999;

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";

function Lines({ text, line }: { readonly text: string; readonly line: number | null }) {
  const box = useRef<HTMLPreElement>(null);
  const lines = useMemo(() => {
    const parts = text.split("\n").map((content, index) => ({ content, number: index + 1 }));
    return parts.length > 1 && parts.at(-1)?.content === "" ? parts.slice(0, -1) : parts;
  }, [text]);
  const hit = line !== null && line <= lines.length ? line : null;
  const light = lines.length > WRAPPED_LINES;
  useLayoutEffect(() => {
    const element = box.current;
    const scroller = element?.parentElement;
    if (element == null || scroller == null) {
      return;
    }
    if (hit === null) {
      scroller.scrollTop = 0;
      return;
    }
    const height = Number.parseFloat(getComputedStyle(element).lineHeight) || 0;
    const row = light ? null : element.querySelector<HTMLElement>("[data-hit]");
    const top = row === null ? (hit - 1) * height : row.offsetTop;
    scroller.scrollTop = Math.max(0, top - scroller.clientHeight / 3);
  }, [hit, light]);
  return light ? (
    <pre className="fv-lines fv-light" ref={box}>
      {hit === null ? null : <i className="fv-hit" style={{ top: `calc(${hit - 1} * 1lh)` }} />}
      <span className="fv-numbers" aria-hidden="true">
        {lines.map(({ number }) => number).join("\n")}
      </span>
      <code>{text}</code>
    </pre>
  ) : (
    <pre className="fv-lines" ref={box}>
      <code>
        {lines.map(({ content, number }) => (
          <span key={number} className="fv-line" data-hit={number === hit || undefined}>
            {`${content}\n`}
          </span>
        ))}
      </code>
    </pre>
  );
}

function Content({
  i18n,
  opened: { view, line },
  way,
  onFile,
}: {
  readonly i18n: I18n;
  readonly opened: Opened;
  readonly way: Way;
  readonly onFile: (file: FileRef) => void;
}) {
  const box = useRef<HTMLElement>(null);
  const follow = useCallback(
    (file: FileRef, element: HTMLElement): void => {
      const near = element.tagName === "A" && !/^[~/]/.test(file.path);
      onFile(near ? { ...file, path: `${folderOf(view.path)}/${file.path}` } : file);
    },
    [onFile, view.path],
  );
  useFileClicks(box, follow);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  useLayoutEffect(() => {
    if (way === "read" && box.current !== null) {
      box.current.scrollTop = 0;
    }
  }, [way]);
  return (
    <section
      className="fv-body"
      ref={box}
      aria-label={view.name}
      data-kind={view.kind}
      data-first-focus
      tabIndex={-1}
    >
      {view.kind === "image" ? (
        <img src={machineFilePath(view.id)} alt={view.name} />
      ) : view.kind !== "text" ? (
        <p className="fv-none">{i18n.t(`chat.fileView.${view.kind}`)}</p>
      ) : way === "read" ? (
        <Markdown text={view.text} document />
      ) : (
        <Lines text={view.text} line={line} />
      )}
    </section>
  );
}

export function FileView({
  i18n,
  port,
  file,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: MachineFilePort;
  readonly file: FileRef;
  readonly onClose: () => void;
}) {
  const [wanted, setWanted] = useState(file);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(true);
  const [way, setWay] = useState<Way>("read");
  const [fetching, setFetching] = useState(false);
  useEffect(() => {
    let current = true;
    const done = (next: Opened | null, why: Problem | null): void => {
      if (current) {
        setOpened(next);
        setProblem(why);
        setBusy(false);
        setWay(next !== null && next.line === null && MARKDOWN.test(next.view.name) ? "read" : "source");
      }
    };
    setBusy(true);
    port.look(wanted.path).then(
      (view) => done({ view, line: wanted.line }, null),
      (error: unknown) => done(null, problemText(i18n, error)),
    );
    return () => {
      current = false;
    };
  }, [i18n, port, wanted]);
  const slow = useLater(busy);
  if (opened === null && problem === null && !slow) {
    return null;
  }
  const view = opened?.view ?? null;
  const download = (path: string): void => {
    setFetching(true);
    void port.download(path).finally(() => setFetching(false));
  };
  return (
    <Dialog
      title={view?.name ?? fileName(wanted.path)}
      closeLabel={i18n.t("chat.fileView.close")}
      onClose={onClose}
      className="file-view"
    >
      {view === null ? null : (
        <div className="fv-top">
          <p title={view.path}>
            <span className="fv-folder">{folderOf(view.path)}</span>
            <span className="fv-weight">{fileSize(i18n, view.size)}</span>
          </p>
          {view.kind === "text" && MARKDOWN.test(view.name) ? (
            <RadioGroup
              className="seg"
              aria-label={i18n.t("chat.fileView.shown")}
              value={way}
              onValueChange={(value) => setWay(value === "read" ? "read" : "source")}
            >
              {(["read", "source"] as const).map((value) => (
                <Radio key={value} value={value} look="plain" className="seg-opt">
                  {i18n.t(`chat.fileView.${value}`)}
                </Radio>
              ))}
            </RadioGroup>
          ) : null}
          <Tip label={i18n.t("chat.file.copy")}>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={i18n.t("chat.file.copy")}
              onClick={() => void copyPath(i18n, view.path)}
            >
              <Copy className="icon-sm" />
            </button>
          </Tip>
          <button
            type="button"
            className="btn btn-outline"
            aria-busy={fetching || undefined}
            onClick={() => download(view.path)}
          >
            <WaitIcon busy={fetching} icon={Download} />
            {i18n.t("chat.file.download")}
          </button>
        </div>
      )}
      <ProblemNote problem={slow ? null : problem} trying={busy} />
      {slow ? (
        <p className="fv-none" role="status">
          <LoaderCircle className="icon-sm spin" />
          {i18n.t("chat.fileView.opening")}
        </p>
      ) : opened === null ? null : (
        <>
          <Content key={opened.view.id} i18n={i18n} opened={opened} way={way} onFile={setWanted} />
          {opened.view.cut ? (
            <p className="fv-cut">{i18n.t("chat.fileView.cut", { size: fileSize(i18n, LOOK_BYTES) })}</p>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
