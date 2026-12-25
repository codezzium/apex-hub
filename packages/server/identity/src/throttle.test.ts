import { describe, expect, test } from "bun:test";
import { clientKey, clientOf } from "./client";
import { originProblem } from "./origin";
import { budgetKey, createThrottle } from "./throttle";
import { createTurnstile } from "./turnstile";

const MINUTE = 60_000;

const setup = () => {
  const clock = { at: 1_000_000 };
  const throttle = createThrottle(() => clock.at);
  const budgets = (client: string) => [
    { key: budgetKey("user:ayse", client), free: 5, forgiveMs: 15 * MINUTE },
    { key: budgetKey("user:ayse", null), free: 50, forgiveMs: 5 * MINUTE },
  ];
  const fail = (client: string, times: number): number => {
    let allowed = 0;
    for (let index = 0; index < times; index += 1) {
      try {
        throttle.begin(budgets(client));
        allowed += 1;
      } catch {}
    }
    return allowed;
  };
  return { clock, throttle, budgets, fail };
};

describe("createThrottle", () => {
  test("counts an attempt before it is answered, so tries in flight cannot pass the limit", () => {
    const { fail } = setup();
    expect(fail("10.0.0.1", 40)).toBe(5);
  });

  test("one client's failures leave another client free", () => {
    const { fail, throttle, budgets } = setup();
    fail("10.0.0.1", 40);
    expect(() => throttle.begin(budgets("10.0.0.1"))).toThrow("too many wrong tries");
    expect(() => throttle.begin(budgets("10.0.0.2")).passed()).not.toThrow();
  });

  test("many clients together still meet the shared limit", () => {
    const { throttle, budgets } = setup();
    for (let index = 0; index < 50; index += 1) {
      throttle.begin(budgets(`10.0.0.${index}`));
    }
    expect(() => throttle.begin(budgets("10.0.1.1"))).toThrow("too many wrong tries");
  });

  test("failures fade with time, and one wrong try after a quiet day does not block", () => {
    const { clock, fail, throttle, budgets } = setup();
    for (let round = 0; round < 12; round += 1) {
      fail("10.0.0.1", 6);
      clock.at += 15 * MINUTE;
    }
    clock.at += 24 * 60 * MINUTE;
    expect(fail("10.0.0.1", 1)).toBe(1);
    expect(() => throttle.begin(budgets("10.0.0.1")).passed()).not.toThrow();
  });

  test("a passed attempt clears the client's own count and only its own share of the common one", () => {
    const { throttle, budgets, fail } = setup();
    fail("10.0.0.1", 4);
    throttle.begin(budgets("10.0.0.1")).passed();
    expect(fail("10.0.0.1", 10)).toBe(5);
    expect(throttle.size).toBe(2);
    throttle.forget("user:ayse");
    expect(throttle.size).toBe(0);
  });

  test("a full table drops single failures first and never a name that is still blocked", () => {
    const { throttle, budgets, fail } = setup();
    fail("10.0.0.1", 10);
    for (let index = 0; index < 25_000; index += 1) {
      throttle.begin([{ key: budgetKey(`junk-${index}`, "10.0.0.2"), free: 5, forgiveMs: MINUTE }]);
    }
    expect(throttle.size).toBeLessThanOrEqual(20_000);
    expect(() => throttle.begin(budgets("10.0.0.1"))).toThrow("too many wrong tries");
  });

  test("a submitted name cannot spell another client's key", () => {
    expect(budgetKey("user:ayse 10.0.0.1", null)).not.toBe(budgetKey("user:ayse", "10.0.0.1"));
    expect(budgetKey("user:ayse 10.0.0.1", "10.0.0.9")).not.toBe(budgetKey("user:ayse", "10.0.0.1"));
  });
});

describe("createTurnstile", () => {
  test("lets a few in at once, serves clients in turn, and refuses a long line", async () => {
    const turnstile = createTurnstile({ atOnce: 1, perClient: 2, waiting: 4 });
    const order: string[] = [];
    const gates: (() => void)[] = [];
    const enter = (client: string, name: string) =>
      turnstile.pass(client, async () => {
        order.push(name);
        await new Promise<void>((resolve) => gates.push(resolve));
      });
    const jobs = [enter("a", "a1"), enter("a", "a2"), enter("a", "a3"), enter("b", "b1")];
    await expect(enter("a", "a4")).rejects.toThrow("too many sign-ins at once");
    for (let index = 0; index < 4; index += 1) {
      while (gates.length <= index) {
        await Bun.sleep(1);
      }
      gates[index]?.();
    }
    await Promise.all(jobs);
    expect(order).toEqual(["a1", "a2", "b1", "a3"]);
  });
});

describe("originProblem", () => {
  test("wants the same host over HTTPS, and allows plain HTTP only on the computer itself", () => {
    const ask = (origin: string | null, host: string, site?: string) =>
      originProblem(
        new Request("http://10.0.0.1:8080/x", {
          headers: {
            host,
            ...(origin === null ? {} : { origin }),
            ...(site === undefined ? {} : { "sec-fetch-site": site }),
          },
        }),
      );
    expect(ask("https://hub.example", "hub.example")).toBeNull();
    expect(ask("http://hub.example", "hub.example")).toBe("plain-http");
    expect(ask("https://evil.example", "hub.example")).toBe("cross-origin");
    expect(ask("https://hub.example", "hub.example", "cross-site")).toBe("cross-origin");
    expect(ask("null", "hub.example")).toBe("cross-origin");
    for (const host of ["127.0.0.1:8080", "localhost:8080", "[::1]:8080", "hub.localhost"]) {
      expect(ask(`http://${host}`, host)).toBeNull();
    }
    expect(ask("http://localhost.evil.example", "localhost.evil.example")).toBe("plain-http");
    expect(ask(null, "hub.example")).toBeNull();
  });
});

describe("clientOf", () => {
  const request = (forwarded?: string) =>
    new Request("https://hub.test/", {
      headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded },
    });

  test("groups addresses: plain IPv4, mapped IPv4, and IPv6 by its /64", () => {
    expect(clientKey("192.0.2.7")).toBe("192.0.2.7");
    expect(clientKey("::ffff:192.0.2.7")).toBe("192.0.2.7");
    expect(clientKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2");
    expect(clientKey("[2001:db8:1:2::9]")).toBe("2001:db8:1:2");
    expect(clientKey("2001:0db8::1")).toBe("2001:db8:0:0");
    expect(clientKey("::1")).toBe("0:0:0:0");
    expect([clientKey(null), clientKey("nonsense"), clientKey("a b")]).toEqual([
      "unknown",
      "unknown",
      "unknown",
    ]);
  });

  test("reads the forwarded address only from a trusted proxy, and only its last entry", () => {
    expect(clientOf(request("203.0.113.5"), "172.17.0.1", false)).toBe("proxy:172.17.0.1");
    expect(clientOf(request(), "172.17.0.1", false)).toBe("172.17.0.1");
    expect(clientOf(request("198.51.100.1, 203.0.113.5"), "172.17.0.1", true)).toBe("203.0.113.5");
    expect(clientOf(request(), "172.17.0.1", true)).toBe("172.17.0.1");
    expect(clientOf(request("x"), "172.17.0.1", true)).toBe("172.17.0.1");
  });
});
