import assert from "node:assert/strict";
import test from "node:test";
import { Interlock } from "../src/interlock.js";
import type { Runner } from "../src/ros.js";

const command = { executable: "ros2", args: ["node", "list"] };

test("starts latched and only an explicit held reset permits commands", async () => {
  const interlock = new Interlock();
  let calls = 0;
  const runner: Runner = async () => {
    calls++;
    return { output: "" };
  };
  assert.throws(() => interlock.execute(runner, {}, command));
  assert.throws(() => interlock.reset(1_999));
  assert.throws(() => interlock.reset(Number.NaN));
  assert.equal(calls, 0);
  interlock.reset(2_000);
  await interlock.execute(runner, {}, command);
  assert.equal(calls, 1);
});

test("stop latches immediately, bypasses the latch, and prevents reset while pending", async () => {
  const interlock = new Interlock();
  interlock.reset(2_000);
  let finish!: () => void;
  const runner: Runner = async (_settings, actual) => {
    assert.equal(interlock.latched, true);
    assert.deepEqual(actual, { executable: "ros2", args: ["service", "list"] });
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { output: "" };
  };
  const pending = interlock.stopRequest(async () => {
    await runner({}, { executable: "ros2", args: ["service", "list"] });
  });
  assert.equal(interlock.latched, true);
  assert.throws(() => interlock.reset(5_000));
  assert.throws(() => interlock.execute(runner, {}, command));
  finish();
  await pending;
  assert.equal(interlock.latched, true);
  interlock.reset(2_000);
  assert.equal(interlock.latched, false);
});

test("failed stop requests never clear the latch and permit a deliberate reset after completion", async () => {
  const interlock = new Interlock();
  const runner: Runner = async () => {
    throw new Error("DDS unavailable");
  };
  interlock.reset(2_000);
  await assert.rejects(
    interlock.stopRequest(async () => {
      await runner({}, command);
    }),
  );
  assert.equal(interlock.latched, true);
  interlock.reset(2_000);
  assert.equal(interlock.latched, false);
});
