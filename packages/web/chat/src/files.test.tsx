import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { ItemLike } from "@apex-hub/core-transcript";
import { FILE_LIMITS, FILE_PROBLEMS, filePath, HubError, type UploadedFile } from "@apex-hub/protocol";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { dragOver, pasteInto, pickFiles, settleKit } from "@apex-hub/web-kit/testing";
import { act, useLayoutEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type ChatSession, ChatView, type ChatViewProps } from "./chat-view";
import { memoryDrafts } from "./drafts";
import {
  createFiles,
  type FileKeep,
  type FilePort,
  fileSize,
  type KeptFile,
  readyOf,
  type UploadEvents,
  type UploadInput,
} from "./files";
import { ModePanel } from "./mode-panel";
import { noticeLabel } from "./rows";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;
let drafts = memoryDrafts();

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  drafts = memoryDrafts();
  document.body.innerHTML = "";
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("chat", l, CHAT_STRINGS[l]);
  }
  return value;
})();

const noop = (): void => undefined;
const fileId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface Upload extends UploadInput {
  readonly events: UploadEvents;
  cancelled: boolean;
}

interface Desk {
  readonly port: FilePort;
  readonly uploads: Upload[];
  readonly discarded: string[];
  readonly warmed: string[];
  finish(n: number, change?: Partial<UploadedFile>): void;
}

const gone = (...ids: string[]): HubError =>
  new HubError("not_found", "a file is no longer on the hub; attach it again", false, {
    problem: "gone",
    ids,
  });

interface MemoryKeep extends FileKeep {
  readonly files: Map<string, KeptFile>;
  readonly left: (readonly string[])[];
  elsewhere(sessionId: string, id: string, file: KeptFile | null): void;
}

function memoryKeep(files: readonly KeptFile[] = [], cut: readonly string[] = []): MemoryKeep {
  const kept = new Map(files.map((file) => [file.id, file]));
  const left: (readonly string[])[] = [];
  let tell: Parameters<FileKeep["watch"]>[0] = noop;
  return {
    files: kept,
    left,
    load: () => ({ files: [...kept.values()], cut }),
    save: (file) => {
      kept.set(file.id, file);
    },
    remove: (_sessionId, id) => {
      kept.delete(id);
    },
    watch: (listener) => {
      tell = listener;
    },
    leave: (sessionIds) => {
      left.push(sessionIds);
    },
    elsewhere: (sessionId, id, file) => tell(sessionId, id, file),
  };
}

function desk(keep?: FileKeep, now: () => number = Date.now): Desk {
  const uploads: Upload[] = [];
  const discarded: string[] = [];
  const warmed: string[] = [];
  let ids = 0;
  const port = createFiles(
    {
      upload(input, events) {
        const upload: Upload = { ...input, events, cancelled: false };
        uploads.push(upload);
        return () => {
          upload.cancelled = true;
        };
      },
      discard: (id) => {
        discarded.push(id);
      },
      warm: (id) => {
        warmed.push(id);
      },
    },
    () => {
      ids += 1;
      return fileId(ids);
    },
    keep,
    now,
  );
  return {
    port,
    uploads,
    discarded,
    warmed,
    finish(n, change = {}) {
      const upload = uploads[n];
      if (upload === undefined) {
        throw new Error(`no upload ${n}`);
      }
      const image = upload.file.type.startsWith("image/");
      upload.events.finished({
        id: upload.id,
        name: upload.name,
        size: upload.file.size,
        mediaType: image ? upload.file.type : "application/octet-stream",
        image,
        ...change,
      });
    },
  };
}

const pdf = (name = "rapor.pdf"): File => new File(["%PDF-1.7"], name, { type: "application/pdf" });
const picture = (name = "ekran.png"): File => new File(["png"], name, { type: "image/png" });
const huge = (): File => {
  const file = new File(["x"], "video.mp4", { type: "video/mp4" });
  Object.defineProperty(file, "size", { value: FILE_LIMITS.fileBytes + 1 });
  return file;
};

const session = (overrides: Partial<ChatSession> = {}): ChatSession => ({
  id: "s1",
  title: "Deneme oturumu",
  machine: "dev-box",
  cwd: "~/proje",
  status: "ready",
  model: null,
  effort: null,
  appliedModel: null,
  appliedEffort: null,
  models: [],
  ultracode: false,
  ultracodeAvailable: null,
  permissionMode: "default",
  fileMode: null,
  archived: false,
  account: null,
  pending: new Set(),
  thinking: null,
  tasks: [],
  compacting: false,
  context: null,
  limits: null,
  ...overrides,
});

const view = (props: Partial<ChatViewProps>) => (
  <ChatView
    modePanel={ModePanel}
    i18n={i18n}
    session={session()}
    items={[]}
    composerDrafts={drafts}
    loaded={true}
    older="none"
    onLoadOlder={noop}
    onSend={noop}
    onInterrupt={noop}
    onStop={noop}
    onAnswer={noop}
    onToggleSidebar={noop}
    onOptions={noop}
    onRename={noop}
    onArchive={noop}
    onDelete={noop}
    onAccount={noop}
    {...props}
  />
);

function render(props: Partial<ChatViewProps>): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(view(props)));
  return container;
}

const update = (props: Partial<ChatViewProps>): void => act(() => root?.render(view(props)));

const find = <T extends Element = HTMLElement>(container: ParentNode, selector: string): T => {
  const element = container.querySelector<T>(selector);
  if (element === null) {
    throw new Error(`no ${selector}`);
  }
  return element;
};

const write = (container: HTMLElement, text: string): void => {
  const area = find<HTMLTextAreaElement>(container, ".prompt textarea");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const ctrlEnter = (container: HTMLElement): void =>
  act(() => {
    find(container, ".prompt textarea").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
    );
  });

function FirstCommit({ see }: { readonly see: () => void }) {
  const first = useRef(see);
  useLayoutEffect(() => {
    first.current();
  }, []);
  return null;
}

const picker = (container: HTMLElement): HTMLInputElement =>
  find<HTMLInputElement>(container, '.composer input[type="file"]');
const sendButton = (container: HTMLElement): HTMLButtonElement =>
  find<HTMLButtonElement>(container, '.composer button[type="submit"]');
const chips = (container: HTMLElement): string[] =>
  [...container.querySelectorAll<HTMLElement>(".composer .file")].map(
    (chip) => `${chip.dataset.state}:${chip.querySelector(".file-text")?.textContent}`,
  );
const note = (container: HTMLElement): string | null => {
  const shown = [...container.querySelectorAll(".cstatus-err")].map((line) => line.textContent);
  if (shown.length > 1) {
    throw new Error(`more than one note: ${shown.join(" | ")}`);
  }
  return shown[0] ?? null;
};
const said = (container: HTMLElement): string | null =>
  find(container, '.composer .say[role="status"]').textContent;
const interruptButton = (container: HTMLElement): HTMLButtonElement | null =>
  container.querySelector<HTMLButtonElement>('.composer button[aria-label="Kes"]');

const stored = (seq: number, opId: string, text: string, files: readonly UploadedFile[]): ItemLike => ({
  seq,
  ts: 0,
  kind: "user_input",
  subtype: null,
  lane: "main",
  visible: true,
  opId,
  payload: JSON.stringify({
    type: "user",
    message: { role: "user", content: text === "" ? [] : [{ type: "text", text }] },
    files: files.map((file) => ({ ...file, place: "folder" })),
  }),
});

const REPORT: UploadedFile = {
  id: fileId(91),
  name: "rapor.pdf",
  size: 2_600_000,
  mediaType: "application/pdf",
  image: false,
};
const SCREEN: UploadedFile = {
  id: fileId(92),
  name: "ekran.png",
  size: 900,
  mediaType: "image/png",
  image: true,
};

describe("the files waiting to be sent", () => {
  test("each file goes up at once under its own id, and what the hub answers is what gets sent", () => {
    const { port, uploads, finish } = desk();
    port.add("s1", [pdf(), picture("")]);
    expect(uploads.map((upload) => [upload.sessionId, upload.id, upload.name])).toEqual([
      ["s1", fileId(1), "rapor.pdf"],
      ["s1", fileId(2), "file"],
    ]);
    uploads[0]?.events.progress(0.5);
    expect(port.list("s1").map((chip) => [chip.state, chip.done])).toEqual([
      ["uploading", 0.5],
      ["uploading", 0],
    ]);
    expect(port.list("s1")[1]?.picture?.startsWith("blob:")).toBe(true);
    finish(0, { mediaType: "application/pdf" });
    finish(1, { name: "resim.png" });
    expect(port.list("s2")).toEqual([]);
    expect(port.take("s1").map((file) => [file.id, file.name, file.mediaType])).toEqual([
      [fileId(1), "rapor.pdf", "application/pdf"],
      [fileId(2), "resim.png", "image/png"],
    ]);
    expect(port.list("s1")).toEqual([]);
  });

  test("a broken upload can be tried again under the same id, and an answer that comes too late changes nothing", () => {
    const { port, uploads, finish, discarded } = desk();
    port.add("s1", [pdf()]);
    uploads[0]?.events.failed("failed");
    expect(port.list("s1")[0]?.state).toBe("failed");
    port.retry("s1", fileId(1));
    expect(uploads.map((upload) => upload.id)).toEqual([fileId(1), fileId(1)]);
    uploads[0]?.events.failed("failed");
    expect(port.list("s1")[0]?.state).toBe("uploading");
    port.retry("s1", fileId(1));
    expect(uploads).toHaveLength(2);
    port.remove("s1", fileId(1));
    expect(uploads[1]?.cancelled).toBe(true);
    expect(discarded).toEqual([fileId(1)]);
    finish(1);
    expect(port.list("s1")).toEqual([]);
  });

  test("a file over the limit never leaves the browser, and more than ten files do not fit", () => {
    const { port, uploads, discarded } = desk();
    port.add("s1", [huge(), ...Array.from({ length: 11 }, (_, n) => pdf(`${n}.pdf`))]);
    expect(port.list("s1")).toHaveLength(FILE_LIMITS.perMessage);
    expect(port.list("s1")[0]?.state).toBe("tooLarge");
    expect(uploads).toHaveLength(FILE_LIMITS.perMessage - 1);
    expect(port.problem("s1")).toBe("tooMany");
    port.remove("s1", fileId(1));
    expect(discarded).toEqual([]);
    expect(port.problem("s1")).toBe("tooMany");
    port.remove("s1", fileId(FILE_LIMITS.perMessage));
    expect(port.problem("s1")).toBeNull();
    port.add("s1", [], true);
    expect(port.problem("s1")).toBe("folder");
    uploads[0]?.events.failed("full");
    expect(port.problem("s1")).toBe("full");
    uploads[1]?.events.failed("tooLarge");
    expect(
      port
        .list("s1")
        .slice(0, 2)
        .map((chip) => chip.state),
    ).toEqual(["failed", "tooLarge"]);
  });

  test("files handed back stand in front of newer ones, and forgetting a session stops its uploads", () => {
    const { port, uploads, discarded } = desk();
    port.add("s1", [pdf("yeni.pdf")]);
    port.giveBack("s1", [REPORT, SCREEN]);
    port.giveBack("s1", [REPORT]);
    expect(port.list("s1").map((chip) => [chip.name, chip.state, chip.picture])).toEqual([
      ["rapor.pdf", "ready", null],
      ["ekran.png", "ready", filePath(SCREEN.id)],
      ["yeni.pdf", "uploading", null],
    ]);
    port.forget("s1");
    expect(port.list("s1")).toEqual([]);
    expect(uploads[0]?.cancelled).toBe(true);
    expect(discarded).toEqual([]);
  });

  test("too many files handed back stay a reason not to send until they fit again", () => {
    const { port } = desk();
    port.giveBack(
      "s1",
      Array.from({ length: FILE_LIMITS.perMessage + 2 }, (_, n) => ({ ...REPORT, id: fileId(50 + n) })),
    );
    expect([readyOf(port.list("s1")), port.problem("s1")]).toEqual(["stuck", "tooMany"]);
    port.remove("s1", fileId(50));
    expect([readyOf(port.list("s1")), port.problem("s1")]).toEqual(["stuck", "tooMany"]);
    port.remove("s1", fileId(51));
    expect([readyOf(port.list("s1")), port.problem("s1")]).toEqual(["ready", null]);
  });

  test("a refusal that names files the hub no longer has brings those back as failed, and another try uploads them under a new id", () => {
    const { port, uploads, finish, discarded } = desk();
    port.add("s1", [pdf(), picture()]);
    finish(0);
    finish(1);
    const sent = port.take("s1");
    port.giveBack("s1", sent, gone(fileId(1), fileId(2)));
    expect(port.list("s1").map((chip) => [chip.state, chip.fault, chip.uploaded])).toEqual([
      ["failed", "gone", null],
      ["failed", "gone", null],
    ]);
    expect(port.list("s1")[1]?.picture?.startsWith("blob:")).toBe(true);
    const shown = port.list("s1")[0]?.id ?? "";
    port.retry("s1", shown);
    expect(uploads[2]?.file).toBe(uploads[0]?.file);
    expect(uploads[2]?.id).toBe(fileId(3));
    expect(port.list("s1")[0]).toMatchObject({ id: shown, state: "uploading", fault: null });
    finish(2);
    port.remove("s1", port.list("s1")[1]?.id ?? "");
    expect(discarded).toEqual([]);
    expect(port.take("s1").map((file) => file.id)).toEqual([fileId(3)]);
  });

  test("an upload tried again after such a refusal is cancelled and discarded under its own new id", () => {
    const { port, uploads, finish, discarded } = desk();
    port.add("s1", [pdf()]);
    finish(0);
    port.giveBack("s1", port.take("s1"), gone(fileId(1)));
    port.retry("s1", fileId(1));
    port.remove("s1", fileId(1));
    expect([uploads[1]?.cancelled, discarded]).toEqual([true, [fileId(2)]]);
  });

  test("the page holds a file until its message was accepted, and no longer", () => {
    const { port, finish } = desk();
    port.add("s1", [pdf()]);
    finish(0);
    const sent = port.take("s1");
    port.accepted(sent);
    port.giveBack("s1", sent, gone(fileId(1)));
    expect(port.list("s1")[0]).toMatchObject({ state: "failed", fault: "lost" });
    port.retry("s1", fileId(1));
    expect(port.list("s1")[0]?.state).toBe("failed");
  });

  test("a refusal for another reason leaves every file ready", () => {
    const { port, finish } = desk();
    port.add("s1", [pdf(), pdf("iki.pdf")]);
    finish(0);
    finish(1);
    port.giveBack("s1", port.take("s1"), new HubError("conflict", "unarchive the session first"));
    expect(port.list("s1").map((chip) => chip.state)).toEqual(["ready", "ready"]);
    port.giveBack("s1", port.take("s1"), gone(fileId(2)));
    expect(port.list("s1").map((chip) => chip.state)).toEqual(["ready", "failed"]);
  });

  test("a full hub is told apart from the person's own full share, and both go away with another try", () => {
    const { port, uploads } = desk();
    port.add("s1", [pdf(), pdf("iki.pdf")]);
    uploads[0]?.events.failed("hubFull");
    expect([port.list("s1")[0]?.state, port.problem("s1")]).toEqual(["failed", "hubFull"]);
    port.retry("s1", fileId(1));
    expect(port.problem("s1")).toBeNull();
    uploads[1]?.events.failed("hubFull");
    port.remove("s1", fileId(2));
    expect(port.problem("s1")).toBeNull();
  });

  test("only ready files are kept for a reload, and one that was sent, removed or forgotten is not", () => {
    let now = 1000;
    const keep = memoryKeep();
    const { port, finish } = desk(keep, () => now);
    port.add("s1", [pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf")]);
    now = 9000;
    finish(1);
    finish(0);
    const names = (): string[] =>
      [...keep.files.values()].sort((a, b) => a.addedAt - b.addedAt).map((file) => file.name);
    expect(names()).toEqual(["a.pdf", "b.pdf"]);
    expect(keep.files.get(fileId(1))).toEqual({
      ...REPORT,
      id: fileId(1),
      name: "a.pdf",
      size: 8,
      mediaType: "application/octet-stream",
      sessionId: "s1",
      addedAt: 1000,
      uploadedAt: 9000,
    });
    port.remove("s1", fileId(1));
    expect(names()).toEqual(["b.pdf"]);
    finish(2);
    const sent = port.take("s1");
    expect(names()).toEqual([]);
    now = 20_000;
    port.giveBack("s1", sent, gone(fileId(3)));
    expect(names()).toEqual(["b.pdf"]);
    expect(keep.files.get(fileId(2))).toMatchObject({ addedAt: 1001, uploadedAt: 9000 });
    port.retry("s1", fileId(3));
    finish(3);
    port.add("s1", [pdf("d.pdf")]);
    finish(4);
    expect(names()).toEqual(["b.pdf", "c.pdf", "d.pdf"]);
    expect(keep.files.get(fileId(4))).toMatchObject({ name: "c.pdf", addedAt: 1002, uploadedAt: 20_000 });
    port.forget("s1");
    expect(names()).toEqual([]);
  });

  test("what another tab adds or takes away follows here, without a word to the hub, and leaves running uploads alone", () => {
    const keep = memoryKeep();
    const { port, uploads, finish, discarded } = desk(keep);
    port.add("s1", [pdf("burada.pdf"), pdf("süren.pdf")]);
    finish(0);
    const there: KeptFile = { ...SCREEN, sessionId: "s1", addedAt: 5, uploadedAt: 5 };
    keep.elsewhere("s1", there.id, there);
    keep.elsewhere("s1", there.id, there);
    expect(port.list("s1").map((chip) => [chip.name, chip.state])).toEqual([
      ["burada.pdf", "ready"],
      ["süren.pdf", "uploading"],
      ["ekran.png", "ready"],
    ]);
    keep.elsewhere("s1", fileId(1), null);
    keep.elsewhere("s1", there.id, null);
    keep.elsewhere("s2", fileId(77), null);
    expect(port.list("s1").map((chip) => chip.name)).toEqual(["süren.pdf"]);
    expect([discarded, uploads[1]?.cancelled]).toEqual([[], false]);
  });

  test("a page that closes says which sessions had files that were not up yet, and the next page says so until something is added", () => {
    const keep = memoryKeep();
    const { port, uploads, finish } = desk(keep);
    port.add("s1", [pdf()]);
    port.add("s2", [pdf()]);
    port.add("s3", [pdf()]);
    port.add("s4", [huge()]);
    finish(0);
    uploads[1]?.events.failed("failed");
    port.leave();
    expect(keep.left).toEqual([["s2", "s3"]]);
    const next = memoryKeep([], ["s2", "s3"]);
    const again = desk(next).port;
    expect([again.problem("s1"), again.problem("s2"), again.problem("s3")]).toEqual([null, "cut", "cut"]);
    again.add("s2", [pdf()]);
    expect(again.problem("s2")).toBeNull();
    again.leave();
    expect(next.left).toEqual([["s2", "s3"]]);
  });

  test("a note about files is gone once a message went out, also without any file", () => {
    const { port } = desk();
    port.add("s1", [], true);
    expect(port.problem("s1")).toBe("folder");
    expect(port.take("s1")).toEqual([]);
    expect(port.problem("s1")).toBeNull();
  });

  test("sizes read in the page's language", () => {
    expect([12, 2048, 2_600_000].map((size) => fileSize(i18n, size))).toEqual(["12 B", "2 KB", "2,5 MB"]);
    expect(fileSize(i18n.as("en"), 2_600_000)).toBe("2.5 MB");
  });
});

describe("files in the composer", () => {
  test("a message with files waits for every upload, then goes out with them, also without any text", () => {
    const { port, uploads, finish } = desk();
    const sent: [string, string[]][] = [];
    const container = render({
      files: port,
      onSend: (text, files) => {
        sent.push([text, files.map((file) => file.name)]);
      },
    });
    expect(find(container, ".prompt-bar").firstElementChild?.getAttribute("aria-label")).toBe("Dosya ekle");
    expect(sendButton(container).disabled).toBe(true);
    pickFiles(picker(container), [pdf(), picture()]);
    expect(chips(container)).toEqual(["uploading:rapor.pdf", "uploading:ekran.png"]);
    expect(container.querySelectorAll('.composer .file[aria-busy="true"]')).toHaveLength(2);
    write(container, "bunlara bak");
    expect(sendButton(container).disabled).toBe(true);
    ctrlEnter(container);
    expect(sent).toEqual([]);
    expect(note(container)).toBe("Bütün dosyalar yüklenince gönderilebilir.");
    act(() => finish(0));
    expect(sendButton(container).disabled).toBe(true);
    act(() => finish(1));
    expect(note(container)).toBeNull();
    expect(chips(container)).toEqual(["ready:rapor.pdf8 B", "ready:ekran.png3 B"]);
    ctrlEnter(container);
    expect(sent).toEqual([["bunlara bak", ["rapor.pdf", "ekran.png"]]]);
    expect(chips(container)).toEqual([]);
    expect(sendButton(container).disabled).toBe(true);
    pickFiles(picker(container), [pdf("tek.pdf")]);
    act(() => finish(uploads.length - 1));
    act(() => sendButton(container).click());
    expect(sent.at(-1)).toEqual(["", ["tek.pdf"]]);
  });

  test("while Claude works, the interrupt button always stays, and the send button comes beside it", () => {
    const { port, uploads, finish } = desk();
    let interrupted = 0;
    const onInterrupt = (): void => {
      interrupted += 1;
    };
    const container = render({ files: port, onInterrupt, session: session({ status: "busy" }) });
    const buttons = (): string =>
      [
        interruptButton(container) === null ? "" : "stop",
        container.querySelector("[type=submit]") === null ? "" : "send",
      ]
        .join(" ")
        .trim();
    expect(buttons()).toBe("stop");
    pickFiles(picker(container), [pdf()]);
    expect(buttons()).toBe("stop");
    act(() => interruptButton(container)?.click());
    expect(interrupted).toBe(1);
    act(() => uploads[0]?.events.failed("failed"));
    expect(buttons()).toBe("stop");
    act(() => find(container, "button.file-pic").click());
    act(() => finish(1));
    expect(buttons()).toBe("stop send");
    expect(sendButton(container).disabled).toBe(false);
    write(container, "yazı");
    act(() => interruptButton(container)?.click());
    expect([interrupted, buttons()]).toEqual([2, "stop send"]);
    update({ files: port, onInterrupt });
    expect(buttons()).toBe("send");
  });

  test("an upload the hub refuses says the hub's reason instead of asking to try again", () => {
    const { port, uploads } = desk();
    const container = render({ files: port });
    pickFiles(picker(container), [pdf("a.pdf")]);
    const why = { problem: "hub_away" };
    act(() => uploads[0]?.events.failed("failed", why));
    expect(note(container)).toBe("Bir dosya yüklenemedi. Hub'a bağlantı yok. Biraz sonra yeniden dene.");
  });

  test("a file that cannot go says at once what to do, in one note, and a key press does not change it", () => {
    const { port, uploads, finish } = desk();
    const container = render({ files: port });
    pickFiles(picker(container), [pdf("a.pdf"), huge(), pdf("b.pdf"), pdf("c.pdf")]);
    expect(note(container)).toBe("1 dosya çok büyük: göndermek için çıkar.");
    act(() => uploads[0]?.events.failed("failed"));
    expect(note(container)).toBe("1 dosya yüklenemedi: tekrarla ya da çıkar.");
    ctrlEnter(container);
    expect(note(container)).toBe("1 dosya yüklenemedi: tekrarla ya da çıkar.");
    act(() => uploads[1]?.events.failed("failed"));
    expect(note(container)).toBe("2 dosya yüklenemedi: tekrarla ya da çıkar.");
    update({ files: port, i18n: i18n.as("en") });
    expect(note(container)).toBe("2 files failed: try again or remove them.");
    update({ files: port });
    act(() => uploads[2]?.events.failed("full"));
    expect(note(container)).toBe("Çok dosya bekliyor: gönder ya da çıkar.");
    for (const name of ["a.pdf", "b.pdf", "c.pdf"]) {
      act(() => find(container, `[aria-label="${name} dosyasını yeniden yükle"]`).click());
    }
    expect(note(container)).toBe("1 dosya çok büyük: göndermek için çıkar.");
    act(() => find(container, '[aria-label="video.mp4 dosyasını çıkar"]').click());
    expect(note(container)).toBeNull();
    ctrlEnter(container);
    expect(note(container)).toBe("Bütün dosyalar yüklenince gönderilebilir.");
    for (const n of [3, 4, 5]) {
      act(() => finish(n));
    }
    expect(note(container)).toBeNull();
  });

  test("the reason that holds a message back stands before what was only refused, which follows after it", () => {
    const { port, uploads } = desk();
    const container = render({ files: port });
    pickFiles(picker(container), [huge(), ...Array.from({ length: 10 }, (_, n) => pdf(`${n}.pdf`))]);
    expect(note(container)).toBe("1 dosya çok büyük: göndermek için çıkar.");
    act(() => find(container, '[aria-label="video.mp4 dosyasını çıkar"]').click());
    expect(note(container)).toBe("Bir mesaja en fazla 10 dosya eklenebilir.");
    act(() => uploads[0]?.events.failed("failed"));
    expect(note(container)).toBe("1 dosya yüklenemedi: tekrarla ya da çıkar.");
    act(() => find(container, "button.file-pic").click());
    expect(note(container)).toBe("Bir mesaja en fazla 10 dosya eklenebilir.");
    act(() => find(container, ".composer .file-x").click());
    expect(note(container)).toBeNull();
  });

  test("the note about running uploads belongs to one key press and does not come back with a later file", () => {
    const { port, finish } = desk();
    const container = render({ files: port });
    pickFiles(picker(container), [pdf()]);
    ctrlEnter(container);
    expect(note(container)).toBe("Bütün dosyalar yüklenince gönderilebilir.");
    act(() => finish(0));
    expect(note(container)).toBeNull();
    pickFiles(picker(container), [picture()]);
    expect(chips(container)).toEqual(["ready:rapor.pdf8 B", "uploading:ekran.png"]);
    expect(note(container)).toBeNull();
    ctrlEnter(container);
    expect(note(container)).toBe("Bütün dosyalar yüklenince gönderilebilir.");
  });

  test("the row of chips moves to one that cannot go, and stays when such a chip is in sight already", async () => {
    const { port, uploads } = desk();
    const container = render({ files: port });
    const moves: number[] = [];
    const at = (): number => moves.at(-1) ?? 0;
    const width = (): number => port.list("s1").length * 214 - 6;
    const boxes = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const place = [...(this.parentElement?.children ?? [])].indexOf(this);
      return this.matches(".file") ? new DOMRect(place * 214 - at(), 0, 208, 44) : new DOMRect(0, 0, 336, 52);
    });
    Object.defineProperties(HTMLElement.prototype, {
      scrollWidth: { configurable: true, get: width },
      scrollLeft: {
        configurable: true,
        get: at,
        set: (left: number) => moves.push(Math.max(0, Math.min(left, width() - 336))),
      },
    });
    const pause = (): Promise<void> => act(async () => Bun.sleep(260));
    const swipeAway = (): void => {
      find(container, ".composer .files").scrollLeft = 514;
    };
    try {
      pickFiles(picker(container), [pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf"), pdf("d.pdf")]);
      expect(moves).toEqual([514]);
      act(() => uploads[0]?.events.failed("failed"));
      act(() => uploads[1]?.events.failed("failed"));
      expect(moves).toEqual([514]);
      await pause();
      expect(moves).toEqual([514, 0]);
      act(() => uploads[2]?.events.failed("failed"));
      await pause();
      pickFiles(picker(container), [pdf("e.pdf")]);
      expect(moves).toEqual([514, 0]);
      act(() => find(container, ".prompt textarea").focus());
      swipeAway();
      ctrlEnter(container);
      await pause();
      expect(moves).toEqual([514, 0, 514, 0]);
      swipeAway();
      pickFiles(picker(container), [pdf("f.pdf")]);
      expect(moves).toEqual([514, 0, 514, 0, 514, 0]);
      swipeAway();
      act(() => find(container, '[aria-label="f.pdf dosyasını çıkar"]').click());
      act(() => find(container, ".prompt textarea").focus());
      await pause();
      expect(at()).toBe(514);
      find(container, ".composer .file:last-child .file-x").focus();
      ctrlEnter(container);
      await pause();
      expect(at()).toBe(514);
    } finally {
      boxes.mockRestore();
      Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
      Reflect.deleteProperty(HTMLElement.prototype, "scrollLeft");
    }
  });

  test("a send the hub refuses brings the text and the files back", async () => {
    const { port, finish } = desk();
    let refuse: (error: Error) => void = noop;
    const container = render({
      files: port,
      onSend: () =>
        new Promise<void>((_resolve, reject) => {
          refuse = reject;
        }),
    });
    pickFiles(picker(container), [picture()]);
    act(() => finish(0));
    write(container, "şuna bak");
    ctrlEnter(container);
    expect(chips(container)).toEqual([]);
    await act(async () => refuse(new HubError("internal")));
    expect(chips(container)).toEqual(["ready:ekran.png3 B"]);
    expect(find(container, ".composer .file img").getAttribute("src")).toBe(filePath(fileId(1)));
    expect(find<HTMLTextAreaElement>(container, ".prompt textarea").value).toBe("şuna bak");
    expect(note(container)).toBe("Gönderilemedi: Hub'da bir şeyler ters gitti. Yazın kutuya geri kondu.");
    ctrlEnter(container);
    await act(async () => refuse(new HubError("not_found")));
    expect(note(container)).toBe("Gönderilemedi: Bu artık yok. Yazın kutuya geri kondu.");
  });

  test("files the hub no longer has come back failed, the note says what to do and goes with them", async () => {
    const { port, uploads, finish } = desk();
    let refuse: (error: Error) => void = noop;
    const container = render({
      files: port,
      onSend: () =>
        new Promise<void>((_resolve, reject) => {
          refuse = reject;
        }),
    });
    pickFiles(picker(container), [picture(), pdf(), pdf("üç.pdf")]);
    for (const n of [0, 1, 2]) {
      act(() => finish(n));
    }
    write(container, "şuna bak");
    ctrlEnter(container);
    await act(async () => refuse(gone(fileId(1), fileId(2))));
    expect(chips(container)).toEqual([
      "failed:ekran.pngHub'da yok",
      "failed:rapor.pdfHub'da yok",
      "ready:üç.pdf8 B",
    ]);
    expect(find<HTMLTextAreaElement>(container, ".prompt textarea").value).toBe("şuna bak");
    expect(sendButton(container).disabled).toBe(true);
    expect(note(container)).toBe("2 dosya hub'da yok: yeniden yükle ya da çıkar.");
    expect(said(container)).toContain("rapor.pdf: Hub'da yok");
    update({ files: port, session: session({ id: "s2" }) });
    expect(note(container)).toBeNull();
    update({ files: port, i18n: i18n.as("en") });
    expect(note(container)).toBe("2 files are gone: try again or remove them.");
    update({ files: port });
    const chip = find(container, ".composer .file");
    act(() => find(chip, "button.file-pic").click());
    expect(find(container, ".composer .file")).toBe(chip);
    expect(document.activeElement).toBe(find(chip, ".file-x"));
    expect(chips(container)[0]).toBe("uploading:ekran.png");
    expect(find(chip, "img").getAttribute("src")).toStartWith("blob:");
    expect(note(container)).toBe("1 dosya hub'da yok: yeniden yükle ya da çıkar.");
    act(() => find(container, '[aria-label="rapor.pdf dosyasını çıkar"]').click());
    expect(note(container)).toBeNull();
    act(() => finish(uploads.length - 1));
    expect(sendButton(container).disabled).toBe(false);
  });

  test("a file from before a reload that the hub no longer has can only be removed, and the note says to add it again", async () => {
    const keep = memoryKeep([
      { ...SCREEN, sessionId: "s1", addedAt: 1, uploadedAt: 1 },
      { ...REPORT, sessionId: "s1", addedAt: 2, uploadedAt: 2 },
    ]);
    const { port } = desk(keep);
    const container = render({ files: port, onSend: () => Promise.reject(gone(SCREEN.id)) });
    await act(async () => ctrlEnter(container));
    expect(chips(container)).toEqual(["failed:ekran.pngHub'da yok", "ready:rapor.pdf2,5 MB"]);
    expect(container.querySelector("button.file-pic")).toBeNull();
    expect(container.querySelector(".composer .file img")).toBeNull();
    expect(note(container)).toBe("1 dosya hub'da yok: çıkarıp yeniden ekle.");
    act(() => find(container, '[aria-label="ekran.png dosyasını çıkar"]').click());
    expect(note(container)).toBeNull();
    expect(chips(container)).toEqual(["ready:rapor.pdf2,5 MB"]);
  });

  test("files kept over a reload stand in the message box in its first paint and can be sent at once", () => {
    const keep = memoryKeep([
      { ...SCREEN, sessionId: "s1", addedAt: 1, uploadedAt: 1 },
      { ...REPORT, sessionId: "s1", addedAt: 2, uploadedAt: 2 },
      { ...REPORT, id: fileId(93), sessionId: "s2", addedAt: 3, uploadedAt: 3 },
    ]);
    const sent: string[][] = [];
    const firstCommit: string[][] = [];
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const { port, warmed } = desk(keep);
    expect(warmed).toEqual([SCREEN.id]);
    const onSend = (_text: string, files: readonly UploadedFile[]): void => {
      sent.push(files.map((file) => file.id));
    };
    act(() =>
      root?.render(
        <>
          {view({ files: port, onSend })}
          <FirstCommit see={() => firstCommit.push(chips(container))} />
        </>,
      ),
    );
    expect(firstCommit).toEqual([["ready:ekran.png900 B", "ready:rapor.pdf2,5 MB"]]);
    expect(find(container, ".composer .file img").getAttribute("src")).toBe(filePath(SCREEN.id));
    act(() => sendButton(container).click());
    expect(sent).toEqual([[SCREEN.id, REPORT.id]]);
    expect([...keep.files.keys()]).toEqual([fileId(93)]);
  });

  test("a hub without room says so in its own words, in both languages", () => {
    const { port, uploads } = desk();
    const container = render({ files: port });
    pickFiles(picker(container), [pdf()]);
    act(() => uploads[0]?.events.failed("hubFull"));
    expect(chips(container)).toEqual(["failed:rapor.pdfYüklenemedi"]);
    expect(note(container)).toBe("Hub'ın diski dolu: sonra yeniden dene.");
    update({ files: port, i18n: i18n.as("en") });
    expect(note(container)).toBe("The hub's disk is full: try again later.");
    update({ files: port });
    act(() => find(container, "button.file-pic").click());
    expect(note(container)).toBeNull();
  });

  test("an upload that a reload cut off is said until a file is added or a message goes out", () => {
    const { port } = desk(memoryKeep([], ["s1"]));
    const container = render({ files: port });
    expect(note(container)).toBe("Yarım kalan yükleme gitti: yeniden ekle.");
    expect(said(container)).toBe("Yarım kalan yükleme gitti: yeniden ekle.");
    write(container, "yine de");
    ctrlEnter(container);
    expect(note(container)).toBeNull();
  });

  test("a message with files only comes back without touching what was typed since", async () => {
    const { port, finish } = desk();
    let refuse: (error: Error) => void = noop;
    const container = render({
      files: port,
      session: session({ id: "only-files" }),
      onSend: () =>
        new Promise<void>((_resolve, reject) => {
          refuse = reject;
        }),
    });
    pickFiles(picker(container), [pdf()]);
    act(() => finish(0));
    ctrlEnter(container);
    write(container, "yeni yazı");
    await act(async () => refuse(new Error("offline")));
    expect(find<HTMLTextAreaElement>(container, ".prompt textarea").value).toBe("yeni yazı");
    expect(chips(container)).toEqual(["ready:rapor.pdf8 B"]);
  });

  test("a failed chip offers another try and says so to a screen reader, a too large one only leaves", () => {
    const { port, uploads } = desk();
    const container = render({ files: port });
    pickFiles(picker(container), [pdf(), huge()]);
    act(() => uploads[0]?.events.failed("failed"));
    expect(chips(container)).toEqual([
      "failed:rapor.pdfYüklenemedi",
      "tooLarge:video.mp450 MB sınırını aşıyor",
    ]);
    expect(said(container)).toBe(
      "1 dosya yüklenemedi: tekrarla ya da çıkar. rapor.pdf: Yüklenemedi, video.mp4: 50 MB sınırını aşıyor",
    );
    expect(container.querySelectorAll("button.file-pic")).toHaveLength(1);
    act(() => find(container, '[aria-label="rapor.pdf dosyasını yeniden yükle"]').click());
    expect(chips(container)[0]).toBe("uploading:rapor.pdf");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("rapor.pdf dosyasını çıkar");
    act(() => uploads[1]?.events.failed("tooLarge"));
    expect(chips(container)[0]).toBe("tooLarge:rapor.pdfÇok büyük");
  });

  test("every note about files is read out from an element that is always there", () => {
    const { port, finish } = desk();
    const container = render({ files: port });
    const voice = find(container, '.composer .say[role="status"]');
    expect(voice.textContent).toBe("");
    dragOver("drop", find(container, ".log"), { folders: 1 });
    expect(said(container)).toBe("Klasör eklenemez; içindeki dosyaları seç.");
    pickFiles(
      picker(container),
      Array.from({ length: 11 }, (_, n) => pdf(`${n}.pdf`)),
    );
    expect(said(container)).toBe("Bir mesaja en fazla 10 dosya eklenebilir.");
    act(() => find(container, ".composer .file-x").click());
    expect(said(container)).toBe("");
    ctrlEnter(container);
    expect(said(container)).toBe("Bütün dosyalar yüklenince gönderilebilir.");
    for (let n = 0; n < FILE_LIMITS.perMessage; n++) {
      act(() => finish(n));
    }
    expect(said(container)).toBe("");
    expect(find(container, '.composer .say[role="status"]')).toBe(voice);
  });

  test("files with the same name are numbered for a screen reader", () => {
    const { port, uploads } = desk();
    const container = render({ files: port });
    pickFiles(picker(container), [picture("image.png"), pdf(), picture("image.png"), picture("image.png")]);
    const buttons = (): (string | null)[] =>
      [...container.querySelectorAll(".composer .file-x")].map((button) => button.getAttribute("aria-label"));
    expect(buttons()).toEqual([
      "image.png (1/3) dosyasını çıkar",
      "rapor.pdf dosyasını çıkar",
      "image.png (2/3) dosyasını çıkar",
      "image.png (3/3) dosyasını çıkar",
    ]);
    act(() => uploads[2]?.events.failed("failed"));
    expect(find(container, "button.file-pic:not([data-picture])").getAttribute("aria-label")).toBe(
      "image.png (2/3) dosyasını yeniden yükle",
    );
    expect(said(container)).toContain("image.png (2/3): Yüklenemedi");
    act(() => find(container, '[aria-label="image.png (1/3) dosyasını çıkar"]').click());
    expect(buttons().at(-1)).toBe("image.png (2/2) dosyasını çıkar");
    expect(chips(container)[0]).toBe("uploading:rapor.pdf");
  });

  test("removing a chip leaves the keyboard on the next one, and after the last one in the text", () => {
    const { port } = desk();
    const container = render({ files: port });
    pickFiles(picker(container), [pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf")]);
    const remove = (name: string): void =>
      act(() => find(container, `[aria-label="${name} dosyasını çıkar"]`).click());
    remove("b.pdf");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("c.pdf dosyasını çıkar");
    remove("c.pdf");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("a.pdf dosyasını çıkar");
    remove("a.pdf");
    expect(document.activeElement).toBe(find(container, ".prompt textarea"));
  });

  test("the up arrow at the start of the text goes to the files above it", () => {
    const { port } = desk();
    const container = render({ files: port });
    const area = find<HTMLTextAreaElement>(container, ".prompt textarea");
    const up = (): string | null | undefined => {
      act(() => {
        area.focus();
        area.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      });
      return document.activeElement?.getAttribute("aria-label");
    };
    expect(up()).toBe("Claude'a yaz…");
    pickFiles(picker(container), [pdf("a.pdf"), pdf("b.pdf")]);
    expect(up()).toBe("b.pdf dosyasını çıkar");
    write(container, "yazı");
    area.setSelectionRange(2, 2);
    expect(up()).toBe("Claude'a yaz…");
    area.setSelectionRange(0, 0);
    expect(up()).toBe("b.pdf dosyasını çıkar");
  });

  test("chips and running uploads stay with their session while another one is open", () => {
    const { port, finish, uploads } = desk();
    const container = render({ files: port });
    pickFiles(picker(container), [pdf()]);
    update({ files: port, session: session({ id: "s2" }) });
    expect(chips(container)).toEqual([]);
    act(() => finish(0));
    expect(uploads[0]?.cancelled).toBe(false);
    update({ files: port });
    expect(chips(container)).toEqual(["ready:rapor.pdf8 B"]);
  });

  test("pasting takes the files only when the clipboard holds no plain text", () => {
    const { port } = desk();
    const container = render({ files: port });
    const area = find(container, ".prompt textarea");
    expect(pasteInto(area, [picture()], "Excel'den\t12")).toBe(false);
    expect(pasteInto(area, [], "düz yazı")).toBe(false);
    expect(chips(container)).toEqual([]);
    expect(pasteInto(area, [picture()])).toBe(true);
    expect(chips(container)).toEqual(["uploading:ekran.png"]);
  });

  test("files can be dropped anywhere in the chat, folders are refused, and other drags are left alone", () => {
    const { port } = desk();
    const container = render({ files: port });
    const log = find(container, ".log");
    const chat = find(container, ".chat");
    expect(dragOver("dragover", log, { types: ["text/plain"] }).prevented).toBe(false);
    expect(chat.hasAttribute("data-drop")).toBe(false);
    expect(dragOver("dragover", log).prevented).toBe(true);
    expect(chat.hasAttribute("data-drop")).toBe(true);
    dragOver("dragleave", chat);
    expect(chat.hasAttribute("data-drop")).toBe(false);
    dragOver("dragover", log);
    expect(dragOver("drop", log, { files: [pdf()], folders: 1 }).prevented).toBe(true);
    expect(chat.hasAttribute("data-drop")).toBe(false);
    expect(chips(container)).toEqual(["uploading:rapor.pdf"]);
    expect(note(container)).toBe("Klasör eklenemez; içindeki dosyaları seç.");
    expect(document.activeElement).toBe(find(container, ".prompt textarea"));
    update({ files: port, session: session({ archived: true }) });
    expect(dragOver("dragover", find(container, ".log")).prevented).toBe(false);
  });

  test("a file dropped on a panel over the chat is not taken", async () => {
    const { port } = desk();
    const container = render({ files: port, fileDefault: "folder" });
    const chat = find(container, ".chat");
    await settleKit(() => find(container, ".pill-end .pill").click());
    const panel = find(document.body, ".mode-panel .mode-switch");
    expect(chat.contains(panel)).toBe(false);
    expect(dragOver("dragover", panel).prevented).toBe(false);
    expect(chat.hasAttribute("data-drop")).toBe(false);
    expect(dragOver("drop", panel, { files: [pdf()] }).prevented).toBe(false);
    expect(chips(container)).toEqual([]);
    expect(find(document.body, ".mode-panel").contains(document.activeElement)).toBe(true);
    expect(dragOver("drop", find(container, ".log"), { files: [pdf()] }).prevented).toBe(true);
    expect(chips(container)).toEqual(["uploading:rapor.pdf"]);
  });

  test("a chat without uploads shows no button and takes no files", () => {
    const container = render({});
    expect(container.querySelector('.composer input[type="file"]')).toBeNull();
    expect(container.querySelector('[aria-label="Dosya ekle"]')).toBeNull();
    expect(dragOver("drop", find(container, ".log"), { files: [pdf()] }).prevented).toBe(false);
    expect(pasteInto(find(container, ".prompt textarea"), [picture()])).toBe(false);
  });
});

describe("files of a sent message", () => {
  test("the row of a message on its way and its stored row look the same and are the same elements", () => {
    const outgoing = [{ opId: "op-1", text: "bak", files: [REPORT, SCREEN], accepted: false }];
    const container = render({ outgoing });
    const row = find(container, ".ev-user");
    const before = row.innerHTML;
    const tile = find<HTMLImageElement>(row, ".file-tile img");
    expect(tile.getAttribute("src")).toBe(filePath(SCREEN.id));
    expect(tile.alt).toBe("ekran.png");
    const open = find<HTMLAnchorElement>(row, "a.file-tile");
    expect([open.getAttribute("href"), open.target, open.rel]).toEqual([
      filePath(SCREEN.id),
      "_blank",
      "noreferrer",
    ]);
    const save = find<HTMLAnchorElement>(row, "a.file");
    expect([save.getAttribute("href"), save.download, save.textContent]).toEqual([
      filePath(REPORT.id),
      "rapor.pdf",
      "rapor.pdf2,5 MB",
    ]);
    expect([...row.children].map((child) => child.className)).toEqual([
      "files files-sent",
      "files files-sent",
      "bubble",
    ]);
    update({ items: [stored(5, "op-1", "bak", [REPORT, SCREEN])] });
    expect(find(container, ".ev-user")).toBe(row);
    expect(find(row, ".file-tile img")).toBe(tile);
    expect(row.innerHTML).toBe(before);
  });

  test("a sent file shows its full name on hover, a picture too", () => {
    const long = "çok uzun bir sözleşme adı, ikinci taraf için hazırlanan son sürüm.pdf";
    const container = render({ items: [stored(5, "op-1", "bak", [{ ...REPORT, name: long }, SCREEN])] });
    expect(find(container, ".files-sent a.file").getAttribute("data-tip")).toBe(long);
    expect(find(container, ".files-sent a.file-tile").getAttribute("data-tip")).toBe("ekran.png");
  });

  test("a message without text shows no empty bubble, before and after it is stored", () => {
    const container = render({ outgoing: [{ opId: "op-2", text: "", files: [SCREEN], accepted: true }] });
    expect(container.querySelector(".bubble")).toBeNull();
    update({ items: [stored(6, "op-2", "", [SCREEN])] });
    expect(container.querySelector(".bubble")).toBeNull();
    expect(container.querySelectorAll(".ev-user .file-tile")).toHaveLength(1);
  });

  test("a sent message comes in once, from its first frame on, and one that already waited does not", () => {
    let now = 1000;
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    try {
      const first = stored(1, "op-0", "eski", []);
      const waiting = { opId: "op-1", text: "bekleyen", accepted: false };
      const container = render({ items: [first], outgoing: [waiting] });
      const enters = () =>
        [...container.querySelectorAll(".ev-user")].map((row) => row.hasAttribute("data-enter"));
      expect(enters()).toEqual([false, false]);
      now = 5000;
      const sent = { opId: "op-2", text: "yeni", accepted: false };
      update({ items: [first], outgoing: [waiting, sent] });
      expect(enters()).toEqual([false, false, true]);
      now = 5050;
      const both = [first, stored(7, "op-1", "bekleyen", []), stored(9, "op-2", "yeni", [])];
      update({ items: both });
      expect(enters()).toEqual([false, false, true]);
      now = 5200;
      const reply: ItemLike = {
        ...stored(12, "", "", []),
        kind: "assistant",
        opId: null,
        payload: JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "text", text: "tamam" }] },
        }),
      };
      update({ items: [...both, reply] });
      expect(enters()).toEqual([false, false, true]);
      now = 9000;
      update({ items: [...both, reply], outgoing: [] });
      expect(enters()).toEqual([false, false, false]);
      update({ items: both, session: session({ id: "s2" }), outgoing: [sent] });
      expect(enters()).toEqual([false, false, false]);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("a message whose file did not reach the machine", () => {
  test("the notice names the file and the reason in the reader's language, never in the hub's words", () => {
    const label = (data: object): string | null => noticeLabel(i18n, "delivery_failed", data);
    const failure = { code: "conflict", message: "a.pdf: there is no room left on this machine's disk" };
    expect(label({ ...failure, problem: "disk_full", file: "a.pdf" })).toBe(
      "Mesajın Claude'a ulaşmadı. a.pdf kaydedilemedi: makinenin diski dolu. Düzelt, sonra yeniden gönder.",
    );
    for (const problem of FILE_PROBLEMS) {
      const text = label({ ...failure, problem, file: "a.pdf" });
      expect([text?.includes("a.pdf "), text?.includes("there is no room")]).toEqual([true, false]);
    }
    const plain = "Mesajın Claude'a ulaşmadı. Bu arada bir şey değişti, bu artık uymuyor.";
    expect(label(failure)).toStartWith(plain);
    expect(label({ ...failure, problem: "other", file: "a.pdf" })).toStartWith(plain);
  });
});

describe("where files go in this session", () => {
  const toggle = (): HTMLElement => {
    const found = [...document.body.querySelectorAll<HTMLElement>('.mode-panel [role="switch"]')].find(
      (row) => row.textContent?.includes("Dosyaları klasöre kaydet"),
    );
    if (found === undefined) {
      throw new Error("no switch for files");
    }
    return found;
  };

  test("the switch says that it is for this session only, on the screen and to a screen reader", async () => {
    const container = render({ fileDefault: "folder" });
    await settleKit(() => find(container, ".pill-end .pill").click());
    const text = (attribute: string): string | null | undefined =>
      document.getElementById(toggle().getAttribute(attribute) ?? "")?.textContent;
    expect(text("aria-labelledby")).toBe("Dosyaları klasöre kaydet");
    expect(text("aria-describedby")).toBe(
      "Claude dosyanın yolunu alır; kapalıyken PDF ve metin mesajın içinde gider (yalnız bu oturum)",
    );
    expect(find(toggle(), ".mode-touch").textContent).toBe("yalnız bu oturum");
  });

  test("the switch shows the value in effect and stores nothing when it equals the person's setting", async () => {
    const picked: unknown[] = [];
    const onOptions = (options: object): void => {
      picked.push(options);
    };
    const container = render({ fileDefault: "folder", onOptions });
    await settleKit(() => find(container, ".pill-end .pill").click());
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    act(() => toggle().click());
    expect(picked).toEqual([{ fileMode: "message" }]);
    update({ fileDefault: "folder", onOptions, session: session({ fileMode: "message" }) });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    act(() => toggle().click());
    expect(picked.at(-1)).toEqual({ fileMode: null });
    update({ fileDefault: "folder", onOptions });
    update({ fileDefault: "message", onOptions });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    act(() => toggle().click());
    expect(picked.at(-1)).toEqual({ fileMode: "folder" });
  });
});
