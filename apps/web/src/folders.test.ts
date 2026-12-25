import { describe, expect, test } from "bun:test";
import type { SessionSummary } from "@apex-hub/protocol";
import { crumbsOf, filterFolders, isPathInput, joinPath, parentOf, recentFolders, shown } from "./folders";

const session = (cwd: string, grantId: string, updatedAt: number): SessionSummary => ({
  id: `${cwd}-${updatedAt}`,
  grantId,
  spaceId: "sp1",
  machineName: "dev-box",
  cwd,
  title: "",
  createdAt: 0,
  updatedAt,
  archived: false,
  pinnedAt: null,
  pinnedInFolder: false,
  readOnly: false,
  state: null,
});

describe("folder helpers", () => {
  test("paths under home are shown with ~ and split into crumbs that point at real paths", () => {
    expect(shown("/home/dev", "/home/dev")).toBe("~");
    expect(shown("/home/dev/shop/api", "/home/dev")).toBe("~/shop/api");
    expect(shown("/home/devops", "/home/dev")).toBe("/home/devops");
    expect(shown("/srv", null)).toBe("/srv");
    expect(crumbsOf("/home/dev/shop/api", "/home/dev")).toEqual([
      { label: "~", path: "/home/dev" },
      { label: "shop", path: "/home/dev/shop" },
      { label: "api", path: "/home/dev/shop/api" },
    ]);
    expect(crumbsOf("/srv/infra", "/home/dev")).toEqual([
      { label: "/", path: "/" },
      { label: "srv", path: "/srv" },
      { label: "infra", path: "/srv/infra" },
    ]);
    expect(crumbsOf("/root", "/")).toEqual([
      { label: "/", path: "/" },
      { label: "root", path: "/root" },
    ]);
  });

  test("joins, goes up and tells paths from filters", () => {
    expect(joinPath("/", "srv")).toBe("/srv");
    expect(joinPath("/home/dev/", "a b")).toBe("/home/dev/a b");
    expect([parentOf("/home/dev"), parentOf("/home"), parentOf("/")]).toEqual(["/home", "/", null]);
    expect(["/x", "~", "~/x", "x", "~x", ".git"].map(isPathInput)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  test("hidden folders show only when asked for or when the filter starts with a dot", () => {
    const names = [".cache", ".config", "Api", "shop"];
    expect(filterFolders(names, "", false)).toEqual(["Api", "shop"]);
    expect(filterFolders(names, "", true)).toEqual(names);
    expect(filterFolders(names, ".c", false)).toEqual([".cache", ".config"]);
    expect(filterFolders(names, "API", false)).toEqual(["Api"]);
    expect(filterFolders(["İzmir", "Ilık", "pi"], "i", false)).toEqual(["İzmir", "Ilık", "pi"]);
    expect(filterFolders(["Ilık"], "ılı", false)).toEqual(["Ilık"]);
  });

  test("recent folders are the latest distinct ones of this access only", () => {
    const list = [
      session("/srv/a", "g1", 3),
      session("/srv/b", "g1", 5),
      session("/srv/a", "g1", 9),
      session("~", "g1", 10),
      session("/other", "g2", 20),
    ];
    expect(recentFolders(list, "g1")).toEqual(["/srv/a", "/srv/b"]);
    expect(recentFolders(list, "g1", 1)).toEqual(["/srv/a"]);
  });
});
