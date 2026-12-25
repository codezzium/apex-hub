import { expect, test } from "bun:test";
import { HubError } from "@apex-hub/protocol";
import type { ConnectionStatus } from "@apex-hub/web-sync";
import { isAway, watchConnection } from "./connection";

const settle = () => new Promise((resolve) => setTimeout(resolve, 1));

test("a lost hub is asked why: the database, the hub itself, or a sign-in that ended", async () => {
  let tell: (status: ConnectionStatus) => void = () => undefined;
  let answer: () => Promise<boolean> = async () => true;
  let out = 0;
  let told = 0;
  let retries = 0;
  const connection = watchConnection({
    sync: {
      onStatus: (listener) => {
        tell = listener;
        return () => undefined;
      },
      retryNow: () => {
        retries += 1;
      },
    },
    signedIn: () => answer(),
    onSignedOut: () => {
      out += 1;
    },
  });
  connection.subscribe(() => {
    told += 1;
  });
  answer = async () => {
    throw new HubError("internal", "x", false, { problem: "database_away" });
  };
  tell("offline");
  await settle();
  expect([connection.reason(), told]).toEqual(["database", 1]);
  answer = async () => {
    throw new HubError("delivery_failed", "x", true, { problem: "hub_away" });
  };
  tell("connecting");
  tell("offline");
  await settle();
  expect([connection.reason(), told, out]).toEqual(["hub", 2, 0]);
  answer = async () => false;
  tell("offline");
  await settle();
  expect(out).toBe(1);
  connection.retry();
  expect(retries).toBe(1);
  expect([isAway(new HubError("internal")), isAway(new Error("x"))]).toEqual([false, false]);
  expect(isAway(new HubError("delivery_failed", "x", true, { problem: "link_dropped" }))).toBe(true);
});
