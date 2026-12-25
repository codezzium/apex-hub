import { afterEach, describe, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { cls } from "./cls";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "./combobox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";
import { Slider } from "./slider";
import { readingTimeout, Toaster, toast } from "./toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

const HOSTS = [
  { label: "dev-box", value: "dev-box" },
  { label: "build-1", value: "build-1" },
  { label: "build-2", value: "build-2" },
];

let root: Root | null = null;

afterEach(() => {
  act(() => {
    toast.dismiss();
    root?.unmount();
  });
  root = null;
  document.body.innerHTML = "";
});

function mount(node: ReactNode): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(node));
  return host;
}

async function settle(work: () => void): Promise<void> {
  await act(async () => {
    work();
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

function type(input: HTMLInputElement, text: string): void {
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("kit behaviour parts", () => {
  test("cls joins only the real class names", () => {
    expect(cls("a", false, undefined, "", null, "b")).toBe("a b");
  });

  test("select opens on press and shows the picked label", async () => {
    const host = mount(
      <Select items={HOSTS}>
        <SelectTrigger size="sm">
          <SelectValue placeholder="Pick a host" />
        </SelectTrigger>
        <SelectContent>
          {HOSTS.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    );
    const trigger = host.querySelector<HTMLElement>(".select-trigger");
    expect(trigger?.className).toBe("select-trigger select-trigger-sm");
    expect(trigger?.hasAttribute("data-placeholder")).toBe(true);
    await settle(() => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    const pick = Array.from(document.querySelectorAll<HTMLElement>(".select-item")).find(
      (item) => item.textContent === "build-2",
    );
    await settle(() => pick?.click());
    expect(host.querySelector(".select-value")?.textContent).toBe("build-2");
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
  });

  test("combobox filters while typing and says when nothing matches", async () => {
    const host = mount(
      <Combobox items={HOSTS}>
        <ComboboxInput placeholder="Find a host" openLabel="Open list" clearLabel="Clear" />
        <ComboboxContent>
          <ComboboxEmpty>No match</ComboboxEmpty>
          <ComboboxList>
            {(item: (typeof HOSTS)[number]) => (
              <ComboboxItem key={item.value} value={item}>
                {item.label}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>,
    );
    const input = host.querySelector<HTMLInputElement>(".combobox-input");
    expect(input?.className).toBe("input combobox-input combobox-input-2");
    expect(host.querySelectorAll(".combobox-action").length).toBe(1);
    if (input === null) {
      throw new Error("no input");
    }
    await settle(() => host.querySelector<HTMLElement>(".combobox-action")?.click());
    expect(document.querySelectorAll(".select-item").length).toBe(3);
    await settle(() => type(input, "build"));
    const found = Array.from(document.querySelectorAll<HTMLElement>(".select-item"));
    expect(found.map((item) => item.textContent)).toEqual(["build-1", "build-2"]);
    await settle(() => found[1]?.click());
    expect(input.value).toBe("build-2");
    expect(host.querySelectorAll(".combobox-action").length).toBe(2);
    await settle(() => host.querySelector<HTMLElement>(".combobox-action:last-child")?.click());
    await settle(() => type(input, "zzz"));
    expect(document.querySelectorAll(".select-item").length).toBe(0);
    expect(document.querySelector(".combobox-empty")?.textContent).toBe("No match");
  });

  test("tooltip content carries its arrow when asked", async () => {
    mount(
      <Tooltip defaultOpen>
        <TooltipTrigger className="btn btn-outline">Copy</TooltipTrigger>
        <TooltipContent arrow>Copy the link</TooltipContent>
      </Tooltip>,
    );
    await settle(() => undefined);
    const tip = document.querySelector(".tooltip");
    expect(tip?.textContent).toBe("Copy the link");
    expect(tip?.querySelector(".tooltip-arrow")).not.toBeNull();
  });

  test("toast shows the type icon and stays longer for long text", async () => {
    expect(readingTimeout("Saved", "All good")).toBeUndefined();
    expect(
      readingTimeout(
        "The session moved",
        "build-1 finished the job and the next account took over after the limit",
      ),
    ).toBeGreaterThan(5000);
    mount(<Toaster closeLabel="Close" position="top-center" />);
    expect(document.querySelector(".toaster")?.getAttribute("data-position")).toBe("top-center");
    let id = "";
    await settle(() => {
      id = toast.warning("Disk almost full", { description: "build-2 has 2 GB left" });
    });
    expect(document.querySelector(".toast-title")?.textContent).toBe("Disk almost full");
    expect(document.querySelector(".toast-desc")?.textContent).toBe("build-2 has 2 GB left");
    expect(document.querySelector(".toast-icon")?.getAttribute("data-type")).toBe("warning");
    expect(document.querySelector(".toast-close")?.getAttribute("aria-label")).toBe("Close");
    await settle(() => toast.update(id, { type: "success", title: "Space freed" }));
    expect(document.querySelector(".toast-title")?.textContent).toBe("Space freed");
    expect(document.querySelector(".toast-icon")?.getAttribute("data-type")).toBe("success");
  });

  test("slider draws one thumb per value", async () => {
    const host = mount(
      <>
        <Slider defaultValue={40} thumbLabel="Volume" />
        <Slider defaultValue={[20, 80]} thumbLabel="Range" size="sm" />
      </>,
    );
    await settle(() => undefined);
    const [single, range] = Array.from(host.querySelectorAll(".slider"));
    expect(single?.querySelectorAll(".slider-thumb").length).toBe(1);
    expect(range?.querySelectorAll(".slider-thumb").length).toBe(2);
    expect(range?.className).toContain("slider-sm");
  });
});
