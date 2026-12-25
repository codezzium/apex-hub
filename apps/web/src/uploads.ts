import {
  filePath,
  type UploadProblem,
  UploadResultSchema,
  uploadPath,
  WireErrorSchema,
} from "@apex-hub/protocol";
import type { FileTransport, UploadFailure } from "@apex-hub/web-chat";
import type { ProblemReason } from "@apex-hub/web-kit";

const REFUSALS: ReadonlyMap<string | undefined, UploadFailure> = new Map<UploadProblem, UploadFailure>([
  ["unsent_full", "full"],
  ["hub_full", "hubFull"],
]);

function refusalOf(status: number, answer: unknown): readonly [UploadFailure, ProblemReason?] {
  if (status === 413) {
    return ["tooLarge"];
  }
  const err: unknown = typeof answer === "object" && answer !== null ? Reflect.get(answer, "err") : null;
  const why = WireErrorSchema.safeParse(err).data?.detail;
  const known = REFUSALS.get(why?.problem);
  return known !== undefined ? [known] : why === undefined ? ["failed"] : ["failed", why];
}

export type UploadRequest = Pick<
  XMLHttpRequest,
  | "open"
  | "setRequestHeader"
  | "send"
  | "abort"
  | "status"
  | "responseText"
  | "upload"
  | "onload"
  | "onerror"
  | "ontimeout"
>;

export function browserUploads(
  request: () => UploadRequest,
  warm: (url: string) => void,
  discard: (id: string) => void,
): FileTransport {
  const fetchPicture = (id: string): void => warm(filePath(id));
  return {
    upload({ sessionId, id, name, file }, events) {
      const sending = request();
      const failed = (): void => events.failed("failed");
      sending.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          events.progress(event.loaded / event.total);
        }
      };
      sending.onload = () => {
        let answer: unknown = null;
        try {
          answer = JSON.parse(sending.responseText);
        } catch {
          answer = null;
        }
        const parsed = UploadResultSchema.safeParse(answer);
        if (sending.status === 200 && parsed.success) {
          if (parsed.data.file.image) {
            fetchPicture(parsed.data.file.id);
          }
          events.finished(parsed.data.file);
        } else {
          events.failed(...refusalOf(sending.status, answer));
        }
      };
      sending.onerror = failed;
      sending.ontimeout = failed;
      sending.open("POST", uploadPath(sessionId, id, name));
      sending.setRequestHeader("content-type", "application/octet-stream");
      sending.send(file);
      return () => sending.abort();
    },
    discard,
    warm: fetchPicture,
  };
}

export function guardDrops(page: Pick<Window, "addEventListener" | "removeEventListener">): () => void {
  const refuse = (event: DragEvent): void => {
    if (!event.defaultPrevented && event.dataTransfer?.types.includes("Files") === true) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    }
  };
  page.addEventListener("dragover", refuse);
  page.addEventListener("drop", refuse);
  return () => {
    page.removeEventListener("dragover", refuse);
    page.removeEventListener("drop", refuse);
  };
}
