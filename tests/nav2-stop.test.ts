import assert from "node:assert/strict";
import test from "node:test";
import { Interlock } from "../src/interlock.js";
import { pauseNav2 } from "../src/nav2-stop.js";

test("Nav2 stop latches before transport and requests only lifecycle PAUSE", async () => {
  const latch = new Interlock();
  latch.reset(2000);
  let finish!: () => void;
  const completion = latch.stopRequest(() =>
    pauseNav2({
      async request(op, params, timeout) {
        assert.equal(latch.latched, true);
        assert.equal(op, "service");
        assert.deepEqual(params, {
          name: "lifecycle_manager_navigation/manage_nodes",
          type: "nav2_msgs/srv/ManageLifecycleNodes",
          request: { command: 1 },
          timeoutMs: 10000,
        });
        assert.equal(timeout, 12000);
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return { success: true };
      },
    }),
  );
  assert.equal(latch.latched, true);
  assert.throws(() => latch.reset(2000));
  finish();
  await completion;
  assert.equal(latch.latched, true);
  latch.reset(2000);
  assert.equal(latch.latched, false);
});

test("Nav2 pause supports explicit managers, rejects negative acknowledgements, and never retries", async () => {
  let calls = 0;
  const worker = {
    async request(_op: string, params?: Record<string, unknown>) {
      calls++;
      assert.equal(params?.name, "/robot/nav_manager/manage_nodes");
      return { success: false };
    },
  };
  const latch = new Interlock();
  latch.reset(2000);
  await assert.rejects(
    latch.stopRequest(() =>
      pauseNav2(worker, "/robot/nav_manager/manage_nodes"),
    ),
    /acknowledge/,
  );
  assert.equal(latch.latched, true);
  assert.equal(calls, 1);
  await assert.rejects(pauseNav2(worker, "../bad"), /valid/);
  assert.equal(calls, 1);
  await assert.rejects(
    latch.stopRequest(() =>
      pauseNav2({
        async request() {
          throw new Error("DDS unavailable");
        },
      }),
    ),
    /DDS unavailable/,
  );
  assert.equal(latch.latched, true);
});
