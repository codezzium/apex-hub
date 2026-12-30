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
import { useFileClicks } from "./file-links";
import { copyPath, fileName } from "./file-menu";
import { TroubleNote } from "./file-trouble";
import { fileSize } from "./files";
import { Markdown } from "./markdown";
import { MediaView } from "./media-view";
import { type LoadPdf, PdfView } from "./pdf-view";

export interface MachineFilePort {
  look(path: string, beside?: string): Promise<MachineFileView>;
  download(path: string): Promise<void>;
}

const MARKDOWN = /\.(?:md|mdx|markdown)$/i;
const DRAWING = /\.svg$/i;

interface Wanted extends FileRef {
  readonly from?: number;
}

export interface Opened {
  readonly view: MachineFileView;
  readonly line: number | null;
  readonly from: number;
}

export const isDrawing = ({ name, kind, cut }: MachineFileView): boolean =>
  kind === "text" && !cut && DRAWING.test(name);

export const hasTwoWays = (view: MachineFileView): boolean =>
  view.kind === "text" && (MARKDOWN.test(view.name) || isDrawing(view));

export type Way = "read" | "source";

const WRAPPED_LINES = 9999;

export const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";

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

function Picture({ i18n, name, src }: { readonly i18n: I18n; readonly name: string; readonly src: string }) {
  const [broken, setBroken] = useState(false);
  return broken ? (
    <TroubleNote i18n={i18n} trouble="unplayable" />
  ) : (
    <img src={src} alt={name} onError={() => setBroken(true)} />
  );
}

export function Content({
  i18n,
  opened: { view, line, from },
  way,
  onFile,
  onAgain,
}: {
  readonly i18n: I18n;
  readonly opened: Opened;
  readonly way: Way;
  readonly onFile: (file: FileRef) => void;
  readonly onAgain: (at: number) => void;
}) {
  const box = useRef<HTMLElement>(null);
  const { kind, name } = view;
  const src = machineFilePath(view.id);
  const drawing = way === "read" && isDrawing(view);
  const follow = useCallback(
    (file: FileRef, element: HTMLElement): void => {
      const near = element.tagName === "A" && !/^[~/]/.test(file.path);
      onFile(near ? { ...file, path: `${folderOf(view.path)}/${file.path}` } : file);
    },
    [onFile, view.path],
  );
  useFileClicks(box, follow);
  useEffect(() => {
    const now = document.activeElement;
    if (
      now !== null &&
      now !== document.body &&
      now.closest(".file-view, .diff-view, .changes-side") === null
    ) {
      return;
    }
    const player = box.current?.querySelector<HTMLElement>("[data-first-focus]");
    (player ?? box.current)?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (way === "read" && box.current !== null) {
      box.current.scrollTop = 0;
    }
  }, [way]);
  return (
    <section
      className="fv-body"
      ref={box}
      aria-label={name}
      data-kind={drawing ? "image" : kind}
      {...(kind === "video" || kind === "audio" ? {} : { "data-first-focus": true })}
      tabIndex={-1}
    >
      {kind === "image" ? (
        <Picture i18n={i18n} name={name} src={src} />
      ) : kind === "video" || kind === "audio" ? (
        <MediaView i18n={i18n} media={{ kind, name, src }} from={from} onAgain={onAgain} />
      ) : kind === "binary" || kind === "empty" ? (
        <p className="fv-none">{i18n.t(`chat.fileView.${kind}`)}</p>
      ) : drawing ? (
        <Picture
          i18n={i18n}
          name={name}
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(view.text)}`}
        />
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
  loadPdf,
}: {
  readonly i18n: I18n;
  readonly port: MachineFilePort;
  readonly file: FileRef;
  readonly onClose: () => void;
  readonly loadPdf?: LoadPdf;
}) {
  const [wanted, setWanted] = useState<Wanted>(file);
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
        setWay(next !== null && next.line === null && hasTwoWays(next.view) ? "read" : "source");
      }
    };
    setBusy(true);
    port.look(wanted.path, wanted.beside).then(
      (view) => done({ view, line: wanted.line, from: wanted.from ?? 0 }, null),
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
  const again = (from: number): void => {
    if (view !== null) {
      setWanted({ path: view.path, line: null, from });
    }
  };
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
          {hasTwoWays(view) ? (
            <RadioGroup
              className="seg"
              aria-label={i18n.t("chat.fileView.shown")}
              value={way}
              onValueChange={(value) => setWay(value === "read" ? "read" : "source")}
            >
              {(["read", "source"] as const).map((value) => (
                <Radio key={value} value={value} look="plain" className="seg-opt">
                  {i18n.t(`chat.fileView.${value === "read" && isDrawing(view) ? "drawing" : value}`)}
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
          {opened.view.kind === "pdf" ? (
            <PdfView
              key={opened.view.id}
              i18n={i18n}
              name={opened.view.name}
              src={machineFilePath(opened.view.id)}
              onAgain={() => again(0)}
              {...(loadPdf === undefined ? {} : { load: loadPdf })}
            />
          ) : (
            <Content
              key={opened.view.id}
              i18n={i18n}
              opened={opened}
              way={way}
              onFile={setWanted}
              onAgain={again}
            />
          )}
          {opened.view.cut ? (
            <p className="fv-cut">{i18n.t("chat.fileView.cut", { size: fileSize(i18n, LOOK_BYTES) })}</p>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
