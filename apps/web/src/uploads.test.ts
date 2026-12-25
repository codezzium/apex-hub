import { describe, expect, test } from "bun:test";
import { UPLOAD_PROBLEMS } from "@apex-hub/protocol";
import type { UploadEvents } from "@apex-hub/web-chat";
import { browserUploads, guardDrops, type UploadRequest } from "./uploads";

const ID = "0d9f8c1e-1111-4222-8333-444455556666";

interface FakeRequest extends UploadRequest {
  status: number;
  responseText: string;
  readonly calls: unknown[];
}

function fakeRequest(): FakeRequest {
  const calls: unknown[] = [];
  return {
    calls,
    status: 0,
    responseText: "",
    upload: new XMLHttpRequest().upload,
    onload: null,
    onerror: null,
    ontimeout: null,
    open: (...args: unknown[]) => {
      calls.push(["open", ...args]);
    },
    setRequestHeader: (...args) => {
      calls.push(["header", ...args]);
    },
    send: (body) => {
      calls.push(["send", body]);
    },
    abort: () => {
      calls.push(["abort"]);
    },
  };
}

function start(name = "rapor.pdf") {
  const request = fakeRequest();
  const warmed: string[] = [];
  const seen: unknown[] = [];
  const events: UploadEvents = {
    progress: (done) => seen.push(done),
    finished: (file) => seen.push(file),
    failed: (reason, why) => seen.push(why === undefined ? reason : `${reason}: ${why.problem}`),
  };
  const file = new File(["abc"], name);
  const cancel = browserUploads(
    () => request,
    (url) => warmed.push(url),
    () => undefined,
  ).upload({ sessionId: "s1", id: ID, name, file }, events);
  const answer = (status: number, body: string): void => {
    request.status = status;
    request.responseText = body;
    request.onload?.call(new XMLHttpRequest(), new ProgressEvent("load"));
  };
  return { request, warmed, seen, file, cancel, answer };
}

const uploaded = { id: ID, name: "resim.png", size: 3, mediaType: "image/png", image: true };

describe("browser uploads", () => {
  test("sends the raw file to the session's address and reports progress and the hub's answer", () => {
    const { request, warmed, seen, file, cancel, answer } = start("satış & ekler.png");
    expect(request.calls).toEqual([
      ["open", "POST", `/api/file/attachments?sessionId=s1&id=${ID}&name=sat%C4%B1%C5%9F+%26+ekler.png`],
      ["header", "content-type", "application/octet-stream"],
      ["send", file],
    ]);
    const { onprogress } = request.upload;
    onprogress?.call(
      new XMLHttpRequest(),
      new ProgressEvent("progress", { lengthComputable: true, loaded: 1, total: 4 }),
    );
    onprogress?.call(new XMLHttpRequest(), new ProgressEvent("progress", { loaded: 1 }));
    answer(200, JSON.stringify({ file: uploaded }));
    expect(seen).toEqual([0.25, uploaded]);
    expect(warmed).toEqual([`/api/file/attachments/${ID}`]);
    cancel();
    expect(request.calls.at(-1)).toEqual(["abort"]);
  });

  test("reads the hub's own reason for a refusal, and takes every other answer as a failed upload", () => {
    const outcome = (status: number, body: string): unknown => {
      const { seen, answer } = start();
      answer(status, body);
      return seen[0];
    };
    const refusal = (problem?: string): string =>
      JSON.stringify({
        ok: false,
        err: { code: "conflict", retry: false, ...(problem === undefined ? {} : { detail: { problem } }) },
      });
    expect(UPLOAD_PROBLEMS.map((problem) => outcome(409, refusal(problem)))).toEqual(["full", "hubFull"]);
    expect(outcome(409, refusal())).toBe("failed");
    expect(outcome(409, refusal("gone"))).toBe("failed: gone");
    expect(outcome(409, refusal("session_archived"))).toBe("failed: session_archived");
    expect(outcome(409, "<html>")).toBe("failed");
    expect(outcome(413, "<html>")).toBe("tooLarge");
    expect(outcome(500, "")).toBe("failed");
    expect(outcome(200, JSON.stringify({ file: { id: "x" } }))).toBe("failed");
    const gone = start();
    gone.request.onerror?.call(new XMLHttpRequest(), new ProgressEvent("error"));
    expect(gone.seen).toEqual(["failed"]);
  });

  test("a file dropped beside the chat does not open in the browser, and the chat's own drop is left alone", () => {
    const release = guardDrops(window);
    const drag = (type: string, types: readonly string[], taken: boolean) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const dataTransfer = { types, dropEffect: "copy" };
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      const target = document.createElement("div");
      document.body.append(target);
      if (taken) {
        target.addEventListener(type, (own) => own.preventDefault());
      }
      target.dispatchEvent(event);
      target.remove();
      return [event.defaultPrevented, dataTransfer.dropEffect];
    };
    expect(drag("dragover", ["Files"], false)).toEqual([true, "none"]);
    expect(drag("drop", ["Files"], false)).toEqual([true, "none"]);
    expect(drag("dragover", ["Files"], true)).toEqual([true, "copy"]);
    expect(drag("dragover", ["text/plain"], false)).toEqual([false, "copy"]);
    release();
    expect(drag("dragover", ["Files"], false)).toEqual([false, "copy"]);
  });
});
