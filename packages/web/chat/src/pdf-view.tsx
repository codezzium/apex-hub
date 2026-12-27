import { type I18n, Tip, useLater } from "@apex-hub/web-kit";
import { LoaderCircle, ZoomIn, ZoomOut } from "lucide-react";
import { memo, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type FileTrouble, TroubleNote } from "./file-trouble";

export interface PdfDrawing {
  readonly canvas: HTMLElement;
  readonly text: HTMLElement;
  readonly done: Promise<void>;
  stop(): void;
}

export interface PdfPage {
  readonly width: number;
  readonly height: number;
  draw(scale: number): PdfDrawing;
}

export interface PdfDocument {
  readonly count: number;
  page(number: number): Promise<PdfPage>;
}

export type OpenPdf = (url: string) => {
  readonly done: Promise<PdfDocument | FileTrouble>;
  stop(): void;
};

export type LoadPdf = () => Promise<OpenPdf>;

const loadPdf: LoadPdf = () => import("./pdf-reader").then(({ openPdf }) => openPdf);

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
const PLAIN = ZOOMS.indexOf(1);
const UPRIGHT_PX = 864;
const MOST_SCALE = 2;
const A4: Size = { width: 595, height: 842 };

interface Size {
  readonly width: number;
  readonly height: number;
}

interface Opened {
  readonly pdf: PdfDocument;
  readonly first: Size;
}

export function scaleOf({ width, height }: Size, room: number, zoom: number): number {
  const most = width > height ? room : Math.min(room, UPRIGHT_PX);
  return Math.min(most / width, MOST_SCALE) * zoom;
}

const Sheet = memo(function Sheet({
  pdf,
  number,
  label,
  first,
  near,
  room,
  zoom,
}: {
  readonly pdf: PdfDocument;
  readonly number: number;
  readonly label: string;
  readonly first: Size;
  readonly near: boolean;
  readonly room: number;
  readonly zoom: number;
}) {
  const [page, setPage] = useState<PdfPage | null>(null);
  const paper = useRef<HTMLElement>(null);
  const shown = useRef<PdfDrawing | null>(null);
  const size = page ?? first;
  const scale = scaleOf(size, room, zoom);
  useEffect(() => {
    if (!near || page !== null) {
      return;
    }
    let current = true;
    pdf.page(number).then(
      (found) => {
        if (current) {
          setPage(found);
        }
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [pdf, number, near, page]);
  useEffect(() => {
    if (!near || page === null) {
      shown.current?.stop();
      shown.current = null;
      paper.current?.replaceChildren();
      return;
    }
    const drawing = page.draw(scale);
    let used = false;
    let left = false;
    drawing.done.then(
      () => {
        if (!left) {
          used = true;
          shown.current?.stop();
          shown.current = drawing;
          paper.current?.replaceChildren(drawing.canvas, drawing.text);
        }
      },
      () => undefined,
    );
    return () => {
      left = true;
      if (!used) {
        drawing.stop();
      }
    };
  }, [near, page, scale]);
  useEffect(
    () => () => {
      shown.current?.stop();
      shown.current = null;
    },
    [],
  );
  return (
    <figure
      ref={paper}
      className="pdf-page"
      aria-label={label}
      data-page={number}
      style={{
        width: Math.floor(size.width * scale),
        height: Math.floor(size.height * scale),
        ["--total-scale-factor" as string]: scale,
      }}
    />
  );
});

function useRoom(box: RefObject<HTMLElement | null>): number {
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) {
      return;
    }
    const measure = (): void => {
      const { paddingLeft, paddingRight } = getComputedStyle(element);
      const padding = (Number.parseFloat(paddingLeft) || 0) + (Number.parseFloat(paddingRight) || 0);
      setRoom(element.clientWidth - padding);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [box]);
  return room;
}

function useNear(box: RefObject<HTMLElement | null>, ready: boolean): ReadonlySet<number> {
  const [near, setNear] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    const root = box.current;
    if (root === null || !ready) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) =>
        setNear((last) => {
          const next = new Set(last);
          for (const { target, isIntersecting } of entries) {
            const number = Number(target.getAttribute("data-page"));
            if (isIntersecting) {
              next.add(number);
            } else {
              next.delete(number);
            }
          }
          return next;
        }),
      { root, rootMargin: "100% 0px" },
    );
    for (const page of root.querySelectorAll("[data-page]")) {
      observer.observe(page);
    }
    return () => observer.disconnect();
  }, [box, ready]);
  return near;
}

function pageInSight(box: HTMLElement): number {
  const middle = box.getBoundingClientRect().top + box.clientHeight / 2;
  const pages = [...box.querySelectorAll("[data-page]")];
  let low = 0;
  let high = pages.length - 1;
  while (low < high) {
    const at = Math.ceil((low + high) / 2);
    if ((pages[at]?.getBoundingClientRect().top ?? 0) <= middle) {
      low = at;
    } else {
      high = at - 1;
    }
  }
  return low + 1;
}

export function PdfView({
  i18n,
  name,
  src,
  onAgain,
  load = loadPdf,
}: {
  readonly i18n: I18n;
  readonly name: string;
  readonly src: string;
  readonly onAgain: () => void;
  readonly load?: LoadPdf;
}) {
  const box = useRef<HTMLElement>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [trouble, setTrouble] = useState<FileTrouble | null>(null);
  const [step, setStep] = useState(PLAIN);
  const [at, setAt] = useState(1);
  const middle = useRef<readonly [number, number] | null>(null);
  const room = useRoom(box);
  const slow = useLater(opened === null && trouble === null);
  const laid = opened !== null && !slow && room > 0;
  const near = useNear(box, laid);
  const zoom = ZOOMS[step] ?? 1;
  useEffect(() => {
    let current = true;
    let stop: () => void = () => undefined;
    const open = async (): Promise<void> => {
      const work = (await load())(src);
      stop = work.stop;
      if (!current) {
        work.stop();
        return;
      }
      const found = await work.done;
      if (typeof found === "string") {
        if (current) {
          setTrouble(found);
        }
        return;
      }
      const first = await found.page(1).catch(() => A4);
      if (current) {
        setOpened({ pdf: found, first: { width: first.width, height: first.height } });
      }
    };
    open().catch(() => {
      if (current) {
        setTrouble("stopped");
      }
    });
    return () => {
      current = false;
      stop();
    };
  }, [src, load]);
  useLayoutEffect(() => {
    const element = box.current;
    const kept = middle.current;
    if (element !== null && kept !== null && zoom > 0) {
      middle.current = null;
      element.scrollLeft = kept[0] * element.scrollWidth - element.clientWidth / 2;
      element.scrollTop = kept[1] * element.scrollHeight - element.clientHeight / 2;
    }
  }, [zoom]);
  const move = (by: number): void => {
    const element = box.current;
    if (element !== null) {
      middle.current = [
        (element.scrollLeft + element.clientWidth / 2) / element.scrollWidth,
        (element.scrollTop + element.clientHeight / 2) / element.scrollHeight,
      ];
    }
    setStep((last) => Math.min(ZOOMS.length - 1, Math.max(0, last + by)));
  };
  const onScroll = useCallback(() => {
    if (box.current !== null) {
      setAt(pageInSight(box.current));
    }
  }, []);
  const count = opened?.pdf.count ?? 0;
  const steps = [
    { by: -1, icon: <ZoomOut className="icon-sm" />, label: "chat.fileView.smaller", end: 0 },
    { by: 1, icon: <ZoomIn className="icon-sm" />, label: "chat.fileView.larger", end: ZOOMS.length - 1 },
  ] as const;
  return (
    <>
      <section
        className="fv-body"
        ref={box}
        aria-label={name}
        data-kind="pdf"
        data-first-focus
        tabIndex={-1}
        onScroll={onScroll}
      >
        {trouble !== null ? (
          <TroubleNote i18n={i18n} trouble={trouble} onAgain={onAgain} />
        ) : slow ? (
          <p className="fv-none" role="status">
            <LoaderCircle className="icon-sm spin" />
            {i18n.t("chat.fileView.opening")}
          </p>
        ) : opened === null || !laid ? null : (
          <div className="pdf-pages">
            {Array.from({ length: count }, (_, index) => index + 1).map((number) => (
              <Sheet
                key={number}
                pdf={opened.pdf}
                number={number}
                label={i18n.t("chat.fileView.page", { at: number, count })}
                first={opened.first}
                near={near.has(number)}
                room={room}
                zoom={zoom}
              />
            ))}
          </div>
        )}
      </section>
      {!laid ? null : (
        <div className="fv-bar">
          <span className="fv-at">{i18n.t("chat.fileView.page", { at: Math.min(at, count), count })}</span>
          {steps.map(({ by, icon, label, end }) => (
            <Tip key={by} label={i18n.t(label)}>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label={i18n.t(label)}
                disabled={step === end}
                onClick={() => move(by)}
              >
                {icon}
              </button>
            </Tip>
          ))}
        </div>
      )}
    </>
  );
}
