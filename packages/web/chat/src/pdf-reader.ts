import {
  GlobalWorkerOptions,
  getDocument,
  InvalidPDFException,
  PasswordException,
  type PDFDocumentProxy,
  type PDFPageProxy,
  TextLayer,
  version,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { OpenPdf, PdfDrawing, PdfPage } from "./pdf-view";

const PARTS = `/assets/pdf-${version}`;
const MOST_PIXELS = 16_000_000;

GlobalWorkerOptions.workerSrc = workerUrl;

function pageOf(page: PDFPageProxy): PdfPage {
  const { width, height } = page.getViewport({ scale: 1 });
  return {
    width,
    height,
    draw(scale): PdfDrawing {
      const most = Math.sqrt(MOST_PIXELS / (width * height));
      const viewport = page.getViewport({ scale: Math.min(scale * Math.max(1, devicePixelRatio), most) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.setAttribute("aria-hidden", "true");
      const text = document.createElement("div");
      text.className = "pdf-text";
      const drawing = page.render({ canvas, viewport });
      const words = new TextLayer({
        textContentSource: page.streamTextContent(),
        container: text,
        viewport: page.getViewport({ scale }),
      });
      return {
        canvas,
        text,
        done: Promise.all([drawing.promise, words.render().catch(() => undefined)]).then(() => undefined),
        stop() {
          drawing.cancel();
          words.cancel();
          canvas.width = 0;
          canvas.height = 0;
          page.cleanup();
        },
      };
    },
  };
}

export const openPdf: OpenPdf = (url) => {
  const task = getDocument({
    url,
    disableRange: true,
    cMapUrl: `${PARTS}/cmaps/`,
    iccUrl: `${PARTS}/iccs/`,
    standardFontDataUrl: `${PARTS}/standard_fonts/`,
    wasmUrl: `${PARTS}/wasm/`,
  });
  return {
    done: task.promise.then(
      (pdf: PDFDocumentProxy) => ({
        count: pdf.numPages,
        page: async (number: number) => pageOf(await pdf.getPage(number)),
      }),
      (error: unknown) =>
        error instanceof PasswordException
          ? "locked"
          : error instanceof InvalidPDFException
            ? "unplayable"
            : "stopped",
    ),
    stop: () => void task.destroy(),
  };
};
