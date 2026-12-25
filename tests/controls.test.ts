import assert from "node:assert/strict";
import test from "node:test";
import {
  configuration,
  dialValue,
  Telemetry,
  telemetryValue,
  workflow,
} from "../src/controls.js";
import { Interlock } from "../src/interlock.js";
import type { Requester } from "../src/worker.js";

test("telemetry never presents absent, stale, or disconnected samples as live", () => {
  const model = new Telemetry();
  assert.equal(model.state(true, 1000, 0), "waiting");
  model.sample(false, 0);
  assert.equal(model.state(true, 1000, 500), "live");
  assert.equal(model.value, false);
  assert.equal(model.state(true, 1000, 1001), "stale");
  assert.equal(model.state(false, 1000, 100), "offline");
  model.invalidate();
  assert.equal(model.state(true, 1000, 100), "offline");
  model.sample(0, 200);
  assert.equal(model.state(true, 1000, 201), "live");
});

test("dial staging clamps bounds and telemetry formatting supports battery percentages", () => {
  assert.equal(dialValue(0.9, 3, { min: 0, max: 1, step: 0.1 }), 1);
  assert.equal(dialValue(0.1, -3, { min: 0, max: 1, step: 0.1 }), 0);
  assert.equal(dialValue(0.2, 1, { step: 0.1 }), 0.3);
  assert.throws(() => dialValue(1, 1, { step: 0 }));
  assert.equal(
    telemetryValue(0.82, { scale: 100, digits: 0, unit: "%" }),
    "82%",
  );
  assert.equal(
    telemetryValue(false, { falseText: "NOT REPORTED" }),
    "NOT REPORTED",
  );
  assert.throws(() => configuration("[]"));
});

test("workflows wait for each response and recheck the software latch before every mutation", async () => {
  const latch = new Interlock();
  latch.reset(2000);
  const calls: string[] = [];
  const worker: Requester = {
    async request(op) {
      calls.push(op);
      if (op === "wait") await latch.stopRequest(async () => {});
      return {};
    },
  };
  await assert.rejects(
    workflow(
      worker,
      {
        steps: [
          { op: "service", params: {} },
          { op: "wait", params: {} },
          { op: "service", params: {} },
        ],
      },
      () => latch.assertAllowed(),
      () => false,
      () => {},
      "test",
    ),
    /latched/,
  );
  assert.deepEqual(calls, ["service", "wait"]);
});

test("failed workflow conditions and cancellation do not dispatch later steps", async () => {
  let count = 0;
  const worker: Requester = {
    async request() {
      count++;
      return { success: false };
    },
  };
  const config = {
    steps: [
      { op: "service", params: {}, requireField: "success", equals: true },
      { op: "service", params: {} },
    ],
  };
  await assert.rejects(
    workflow(
      worker,
      config,
      () => {},
      () => false,
      () => {},
      "test",
    ),
    /condition failed/,
  );
  assert.equal(count, 1);
  await assert.rejects(
    workflow(
      worker,
      config,
      () => {},
      () => true,
      () => {},
      "test",
    ),
    /cancelled/,
  );
  assert.equal(count, 1);
});
