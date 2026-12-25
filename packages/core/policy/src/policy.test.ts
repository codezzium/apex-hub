import { describe, expect, test } from "bun:test";
import { createPolicy } from "./policy";

const alice = { realm: "user", id: "u_alice" } as const;
const bob = { realm: "user", id: "u_bob" } as const;
const session = { id: "s_1", ownerId: "u_alice" };

describe("policy", () => {
  test("a person sees only their own sessions by default", () => {
    const policy = createPolicy();
    expect(policy.canViewSession(alice, session)).toBe(true);
    expect(policy.canViewSession(bob, session)).toBe(false);
  });

  test("module visibility rules can widen access for people", () => {
    const policy = createPolicy();
    policy.addVisibilityRule("fixture.shared", (_viewer, s) => s.id.startsWith("shared-"));
    expect(policy.canViewSession(bob, { id: "shared-1", ownerId: "u_alice" })).toBe(true);
    expect(policy.canViewSession(bob, session)).toBe(false);
  });

  test("a throwing rule denies instead of breaking the check", () => {
    const policy = createPolicy();
    policy.addVisibilityRule("broken", () => {
      throw new Error("boom");
    });
    expect(policy.canViewSession(bob, session)).toBe(false);
    expect(policy.canViewSession(alice, session)).toBe(true);
  });

  test("actions and rules are unique", () => {
    const policy = createPolicy();
    policy.addAction("fixture.share");
    expect(policy.hasAction("fixture.share")).toBe(true);
    expect(policy.actions()).toEqual(["fixture.share"]);
    expect(() => policy.addAction("fixture.share")).toThrow("already registered");
    policy.addVisibilityRule("r", () => false);
    expect(() => policy.addVisibilityRule("r", () => false)).toThrow("already registered");
    expect(policy.visibilityRules()).toEqual(["r"]);
  });
});
