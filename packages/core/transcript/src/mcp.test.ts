import { expect, test } from "bun:test";
import { endActivity, parseActivity, QUIET_ACTIVITY, reduceActivity } from "./activity";
import { classifyLine } from "./classify";
import { mcpTroubles } from "./mcp";

const init = (mcp_servers: unknown) =>
  classifyLine(JSON.stringify({ type: "system", subtype: "init", session_id: "s", mcp_servers }));

test("only servers that failed or need a sign-in are troubles, failed ones first", () => {
  expect(
    mcpTroubles([
      { name: "docs", status: "connected" },
      { name: "tracker", status: "needs-auth" },
      { name: "db", status: "failed", source: "project" },
      { name: "off", status: "disabled" },
      { name: "slow", status: "pending" },
      { name: "", status: "failed" },
      { name: 7, status: "failed" },
      null,
    ]),
  ).toEqual([
    { name: "db", state: "failed" },
    { name: "tracker", state: "needs-auth" },
  ]);
  expect([mcpTroubles(undefined), mcpTroubles("x")]).toEqual([[], []]);
});

test("a name cannot hide what it is, and neither length nor number is without end", () => {
  const [first] = mcpTroubles([{ name: `a\u202eb\n${"x".repeat(500)}`, status: "failed" }]);
  expect(first?.name).toHaveLength(200);
  expect(first?.name.startsWith("a\ufffdb\ufffdx")).toBe(true);
  expect(
    mcpTroubles(Array.from({ length: 50 }, (_, at) => ({ name: `s${at}`, status: "failed" }))),
  ).toHaveLength(20);
});

test("every start of a turn says it anew, and it is over when claude ends", () => {
  const broken = reduceActivity(QUIET_ACTIVITY, init([{ name: "db", status: "failed" }]), 1);
  expect(broken.mcp).toEqual([{ name: "db", state: "failed" }]);
  expect(parseActivity(JSON.stringify(broken)).mcp).toEqual(broken.mcp);
  expect(reduceActivity(broken, init([{ name: "db", status: "failed" }]), 2)).toBe(broken);
  expect(reduceActivity(broken, init([{ name: "db", status: "connected" }]), 2).mcp).toEqual([]);
  expect(endActivity(broken).mcp).toEqual([]);
  expect(parseActivity(JSON.stringify({ mcp: [{ name: "x", state: "odd" }, 3] })).mcp).toEqual([]);
  expect(parseActivity("{}").mcp).toEqual([]);
});

test("the hub's own tools are no server of the person", () => {
  expect(mcpTroubles([{ name: "apex-hub", status: "failed", source: "sdk" }])).toEqual([]);
});
