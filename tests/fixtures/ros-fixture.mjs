import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const ros = createRequire(import.meta.url)(process.argv[2]);
await ros.init();
const name = `streamdeck_fixture_${process.pid}`;
const namespace = process.argv[3] || "";
const prefix = `${namespace}/${name}`;
const node = ros.createNode(name, namespace);
node.declareParameter(
  new ros.Parameter("gain", ros.ParameterType.PARAMETER_DOUBLE, 1),
);
node.declareParameter(
  new ros.Parameter("count", ros.ParameterType.PARAMETER_INTEGER, 2n),
);
node.createService(
  "example_interfaces/srv/AddTwoInts",
  `${prefix}/add`,
  (request) => ({ sum: request.a + request.b }),
);
let state = 1;
const labels = { 1: "unconfigured", 2: "inactive", 3: "active" };
node.createService(
  "lifecycle_msgs/srv/GetState",
  `${prefix}/get_state`,
  () => ({ current_state: { id: state, label: labels[state] } }),
);
node.createService(
  "lifecycle_msgs/srv/ChangeState",
  `${prefix}/change_state`,
  (request) => {
    const transition = { "1:1": 2, "2:3": 3, "3:4": 2, "2:2": 1 }[
      `${state}:${request.transition.id}`
    ];
    if (!transition) return { success: false };
    state = transition;
    return { success: true };
  },
);
const Fibonacci = ros.require("example_interfaces/action/Fibonacci");
const action = new ros.ActionServer(
  node,
  Fibonacci,
  `${prefix}/fibonacci`,
  async (handle) => {
    const sequence = [0, 1];
    for (let index = 2; index < handle.request.order; index++) {
      if (handle.isCancelRequested) {
        handle.canceled();
        return new Fibonacci.Result({ sequence });
      }
      sequence.push((sequence[index - 1] + sequence[index - 2]) % 1000000);
      handle.publishFeedback(new Fibonacci.Feedback({ sequence }));
      await delay(50);
    }
    handle.succeed();
    return new Fibonacci.Result({ sequence });
  },
  null,
  null,
  () => ros.CancelResponse.ACCEPT,
);
const publisher = node.createPublisher(
  "std_msgs/msg/Float64",
  `${prefix}/value`,
);
let paused = false;
const relativePublisher = node.createPublisher("std_msgs/msg/Float64", "value");
const sample = Number(process.argv[4] || 0.82);
const timer = node.createTimer(100_000_000n, () => {
  if (!paused) {
    publisher.publish({ data: sample });
    relativePublisher.publish({ data: sample });
  }
});
ros.spin(node);
console.log("ROS_FIXTURE_READY:" + JSON.stringify({ name, prefix }));
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  paused = JSON.parse(line).paused === true;
});
await new Promise((resolve) => input.once("close", resolve));
timer.cancel();
action.destroy();
node.destroy();
ros.shutdown();
