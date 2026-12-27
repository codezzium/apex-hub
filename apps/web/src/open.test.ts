import { describe, expect, test } from "bun:test";
import { cameFromHub, linkIn } from "./open";

describe("the page between the hub and a site", () => {
  test("reads the link behind the hash and nothing that is no link", () => {
    const link = "http://box-8090.localhost:8792/a?b=1#c";
    expect(linkIn(`#${encodeURIComponent(link)}`)).toBe(link);
    for (const wrong of ["", "#", "#javascript%3Aalert(1)", "#/x", "#%", "#https%3A%2F%2F"]) {
      expect(linkIn(wrong)).toBeNull();
    }
  });

  test("knows whether the person came from the hub itself", () => {
    expect(cameFromHub("https://hub.example.com/x", "https://hub.example.com")).toBe(true);
    for (const other of ["", "https://evil.example/", "https://hub.example.com.evil.example/"]) {
      expect(cameFromHub(other, "https://hub.example.com")).toBe(false);
    }
  });
});
