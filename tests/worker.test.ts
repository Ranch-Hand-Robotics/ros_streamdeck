import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { spawn } from "node:child_process";
import test from "node:test";
import { FRAME_PREFIX, RosWorker } from "../src/worker.js";

function fake() {
  const requests: Record<string, unknown>[] = [];
  const child = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    stdin: Writable;
  };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({
    write(data, _encoding, callback) {
      requests.push(JSON.parse(data.toString()));
      callback();
    },
  });
  const worker = new RosWorker(
    {
      manifest: "D:\\ROS Workspace\\pixi.toml",
      rclnodejsPath: "E:\\Native Packages\\rclnodejs",
    },
    "D:\\Plugin\\worker.mjs",
    (() => child) as unknown as typeof spawn,
  );
  const frame = (value: object) =>
    child.stdout.write(
      FRAME_PREFIX + JSON.stringify({ v: 1, ...value }) + "\n",
    );
  return { child, worker, requests, frame };
}

test("worker IPC correlates out-of-order replies and ignores native log output", async () => {
  const { child, worker, requests, frame } = fake();
  const first = worker.request("first");
  const second = worker.request("second");
  child.stdout.write("native ROS log output\n");
  frame({ id: requests[1].id, ok: true, result: 2 });
  frame({ id: requests[0].id, ok: true, result: 1 });
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  frame({ event: "heartbeat" });
  assert.equal(worker.connected, true);
  child.emit("close");
  await worker.close();
});

test("worker timeout does not retry and disconnect rejects outstanding operations", async () => {
  const { child, worker, requests } = fake();
  await assert.rejects(
    worker.request("service", {}, 100),
    /outcome is unknown/,
  );
  assert.equal(requests.length, 1);
  const pending = worker.request("service");
  child.emit("exit", 1);
  await assert.rejects(pending, /Worker exited/);
  await assert.rejects(worker.request("service"), /never replayed/);
  child.emit("close");
  await worker.close();
});
