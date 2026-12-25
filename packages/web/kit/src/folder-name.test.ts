import { expect, test } from "bun:test";
import { folderName } from "./folder-name";

test("names a folder by its last part", () => {
  expect(folderName("/home/dev/shop/")).toBe("shop");
  expect(folderName("C:\\work\\api")).toBe("api");
  expect(folderName("/")).toBe("/");
  expect(folderName("~")).toBe("~");
});
