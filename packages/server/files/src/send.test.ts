import { expect, test } from "bun:test";
import { refuse } from "@apex-hub/protocol";
import { sendTool } from "./send";

const place = { sessionId: "s_1", grantId: "g_1", cwd: "/srv/shop" };

test("files that are there are shown, and a path of Windows is looked up as its shell knows it", async () => {
  const seen: string[] = [];
  const tool = sendTool(async ({ cwd }, path) => {
    seen.push(`${cwd} ${path}`);
  });
  expect(await tool.call(place, { files: ["D:\\Oyun\\köy.jpg", "rapor.pdf"], caption: "İki dosya" })).toEqual(
    {
      text: "2 files shown to the user.",
    },
  );
  expect(await tool.call(place, { files: "/srv/a.png" })).toEqual({ text: "1 file shown to the user." });
  expect(seen).toEqual(["/srv/shop /d/Oyun/köy.jpg", "/srv/shop rapor.pdf", "/srv/shop /srv/a.png"]);
});

test("one file that is missing holds all of them back and is named to claude", async () => {
  const tool = sendTool(async (_place, path) => {
    if (path !== "/srv/a.png") {
      throw path === "/srv"
        ? refuse("file_is_folder", { path })
        : refuse("file_not_there", { path, machine: "shop", user: "ayse" });
    }
  });
  expect(await tool.call(place, { files: ["/srv/a.png", "/srv/b.png", "/srv"] })).toEqual({
    text: "Nothing was shown: /srv/b.png is not on shop, or ayse may not open it; /srv is a folder",
    isError: true,
  });
});

test("a machine that cannot be asked right now does not hold the files back", async () => {
  const tool = sendTool(() => Promise.reject(refuse("machine_lost", { machine: "shop" })));
  expect(await tool.call(place, { files: ["/srv/a.png"] })).toEqual({ text: "1 file shown to the user." });
});

test("a call without paths is told what is wrong", async () => {
  const tool = sendTool(async () => undefined);
  for (const input of [
    null,
    {},
    { files: [] },
    { files: [""] },
    { files: [3] },
    { files: Array(51).fill("a") },
  ]) {
    expect(await tool.call(place, input)).toMatchObject({ isError: true });
  }
});
