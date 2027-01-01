import { afterEach, describe, expect, test } from "bun:test";
import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Avatar } from "./avatar";
import { avatarInitials } from "./avatar-initials";
import { Dialog } from "./dialog";
import { Progress, progressPercent } from "./progress";
import { Spinner, spinnerClass } from "./spinner";
import { Switch } from "./switch";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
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

function Harness() {
  const [on, setOn] = useState(false);
  return <Switch checked={on} onChange={setOn} aria-label="Sound" tone="success" />;
}

describe("kit parts", () => {
  test("a dialog that takes another one's place does not fade in again, a fresh one does", () => {
    const one = (name: string) => (
      <Dialog key={name} title={name} closeLabel="Close" onClose={() => undefined}>
        {name}
      </Dialog>
    );
    const seen = () =>
      [...document.body.querySelectorAll(".dialog-backdrop")].map((item) => [
        item.querySelector(".dialog-body")?.textContent,
        item.hasAttribute("data-swapped"),
      ]);
    mount(one("first"));
    expect(seen()).toEqual([["first", false]]);
    act(() => root?.render(one("second")));
    expect(seen()).toEqual([["second", true]]);
    act(() => root?.render(null));
    act(() => root?.render(one("third")));
    expect(seen()).toEqual([["third", false]]);
  });

  test("progress clamps to the track and turns indeterminate without a value", () => {
    expect(progressPercent(30, 120)).toBe(25);
    expect(progressPercent(140, 100)).toBe(100);
    expect(progressPercent(-5, 100)).toBe(0);
    expect(progressPercent(null, 100)).toBeNull();
    expect(progressPercent(5, 0)).toBeNull();
    const host = mount(
      <>
        <Progress value={40} label="Used" tone="warning" />
        <Progress value={null} label="Waiting" size="sm" />
      </>,
    );
    const [known, unknown] = Array.from(host.querySelectorAll<HTMLElement>("[role=progressbar]"));
    expect(known?.className).toBe("progress progress-warning");
    expect(known?.getAttribute("aria-valuenow")).toBe("40");
    expect(known?.querySelector<HTMLElement>(".progress-bar")?.style.width).toBe("40%");
    expect(unknown?.hasAttribute("data-indeterminate")).toBe(true);
    expect(unknown?.hasAttribute("aria-valuenow")).toBe(false);
  });

  test("avatar shows initials, keeps them when the picture fails, and marks status", () => {
    expect(avatarInitials("  ılık   öğle  rüzgârı")).toBe("IÖ");
    expect(avatarInitials("")).toBe("?");
    const host = mount(<Avatar name="Night Shift" src="/missing.png" status="online" size="lg" />);
    const avatar = host.querySelector<HTMLElement>(".avatar");
    expect(avatar?.className).toBe("avatar avatar-lg");
    expect(avatar?.getAttribute("aria-label")).toBe("Night Shift");
    expect(host.querySelector(".avatar-fallback")?.textContent).toBe("NS");
    const image = host.querySelector("img");
    expect(image).not.toBeNull();
    act(() => image?.dispatchEvent(new Event("error")));
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector(".avatar-badge")).not.toBeNull();
  });

  test("switch flips its checked state through onChange", () => {
    const host = mount(<Harness />);
    const button = host.querySelector<HTMLButtonElement>("[role=switch]");
    expect(button?.getAttribute("aria-checked")).toBe("false");
    expect(button?.className).toBe("switch switch-success");
    act(() => button?.click());
    expect(button?.getAttribute("aria-checked")).toBe("true");
  });

  test("spinner announces itself only when it has a label", () => {
    expect(spinnerClass("ring", "lg", "x")).toBe("spinner spinner-ring spinner-lg x");
    const host = mount(
      <>
        <Spinner />
        <Spinner variant="ring" label="Loading" />
      </>,
    );
    const [quiet, loud] = Array.from(host.querySelectorAll("svg"));
    expect(quiet?.getAttribute("aria-hidden")).toBe("true");
    expect(quiet?.querySelectorAll("line").length).toBe(8);
    expect(loud?.getAttribute("role")).toBe("status");
    expect(loud?.querySelector(".spinner-dash")).not.toBeNull();
  });
});
