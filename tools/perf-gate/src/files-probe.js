(() => {
  if (window.__files) {
    return;
  }
  const need = (selector) => {
    const found = document.querySelector(selector);
    if (found === null) {
      throw new Error(`nothing here: ${selector}`);
    }
    return found;
  };
  const picture = () =>
    new Promise((resolve) => {
      const canvas = document.createElement("canvas");
      canvas.width = 900;
      canvas.height = 600;
      const pen = canvas.getContext("2d");
      pen.fillStyle = "#805ad5";
      pen.fillRect(0, 0, 900, 600);
      pen.fillStyle = "#f6e05e";
      pen.fillRect(120, 120, 400, 300);
      canvas.toBlob(resolve, "image/png");
    });
  const HEADS = { pdf: "%PDF-1.4\n", docx: "PK\u0003\u0004" };
  const make = async ({ name, kb = 40 }) => {
    const kind = name.split(".").at(-1);
    if (kind === "png") {
      return new File([await picture()], name, { type: "image/png" });
    }
    const block = new Uint8Array(1024);
    return new File([HEADS[kind] ?? "", ...Array.from({ length: kb }, () => block)], name);
  };
  const carry = async (list) => {
    const data = new DataTransfer();
    for (const spec of list) {
      data.items.add(await make(spec));
    }
    return data;
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const pick = async (...list) => {
    const input = need('.composer input[type="file"]');
    input.files = (await carry(list)).files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const paste = async (...list) => {
    const event = new ClipboardEvent("paste", {
      clipboardData: await carry(list),
      bubbles: true,
      cancelable: true,
    });
    if (need(".composer textarea").dispatchEvent(event)) {
      throw new Error("the composer did not take the pasted files");
    }
  };
  const drop = async (...list) => {
    const dataTransfer = await carry(list);
    const send = (type) =>
      need(".chat .log").dispatchEvent(
        new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }),
      );
    if (send("dragover")) {
      throw new Error("the chat does not take dragged files");
    }
    await wait(400);
    if (send("drop")) {
      throw new Error("the chat did not take the dropped files");
    }
  };
  const type = (text) => {
    const area = need(".composer textarea");
    area.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
    window.__files.typed = text;
  };
  const clear = () => {
    for (const button of document.querySelectorAll(".composer .file-x")) {
      button.click();
    }
    if (document.querySelector(".composer textarea") !== null) {
      type("");
    }
  };
  const shown = (element) => {
    const { width, height } = element.getBoundingClientRect();
    const seen = element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    return seen && width > 0 && height > 0;
  };
  const all = (root, selector) => [...(root?.querySelectorAll(selector) ?? [])].filter(shown);
  const states = () =>
    all(document, ".composer .file")
      .map((chip) => chip.dataset.state)
      .join(" ");
  const note = () => {
    const row = need(".cstatus");
    const line = row.querySelector(".cstatus-err");
    if (line === null) {
      return "";
    }
    const whole =
      line.scrollWidth <= line.clientWidth &&
      row.clientHeight <= Number.parseFloat(getComputedStyle(row).minHeight);
    return whole ? line.textContent : `does not fit: ${line.textContent}`;
  };
  const stuckInSight = () => {
    const strip = need(".composer .files").getBoundingClientRect();
    return all(document, '.composer .file:is([data-state="failed"], [data-state="tooLarge"])').some(
      (chip) => {
        const { left, right } = chip.getBoundingClientRect();
        return left >= strip.left - 1 && right <= strip.right + 1;
      },
    );
  };
  const askToSend = () => {
    const area = need(".composer textarea");
    area.focus();
    area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
  };
  const watch = (selector) => {
    window.__files.seen = false;
    const look = () => {
      window.__files.seen ||= all(document, selector).length > 0;
      if (!window.__files.seen) {
        requestAnimationFrame(look);
      }
    };
    look();
  };
  const lastSent = () => {
    const row = all(document, ".log .ev-user").at(-1);
    return {
      text: all(row, ".bubble")[0]?.textContent ?? "",
      waiting: row?.dataset.waiting !== undefined,
      pictures: all(row, ".file-tile img").filter((image) => image.complete && image.naturalWidth > 0).length,
      files: all(row, ".file-name")
        .map((name) => name.textContent)
        .join(" "),
    };
  };

  window.__files = {
    pick,
    paste,
    drop,
    type,
    clear,
    states,
    note,
    stuckInSight,
    askToSend,
    watch,
    lastSent,
    typed: "",
    seen: false,
  };
})();
