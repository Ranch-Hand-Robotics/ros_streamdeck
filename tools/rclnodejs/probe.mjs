import { createRequire } from "node:module";
import path from "node:path";

const packagePath = process.env.RCLNODEJS_PACKAGE;
if (!packagePath || !path.isAbsolute(packagePath)) {
  throw new Error(
    "Set RCLNODEJS_PACKAGE to the absolute path of a built rclnodejs package.",
  );
}
const rclnodejs = createRequire(import.meta.url)(packagePath);

await rclnodejs.init();
const node = new rclnodejs.Node(`streamdeck_probe_${process.pid}`);
const topic = `/streamdeck_probe_${process.pid}`;
const token = `probe-${Date.now()}`;
let received = false;
node.createSubscription("std_msgs/msg/String", topic, (message) => {
  if (message.data === token) received = true;
});
const publisher = node.createPublisher("std_msgs/msg/String", topic);
const timer = setInterval(() => publisher.publish({ data: token }), 200);
rclnodejs.spin(node);

try {
  const deadline = Date.now() + 10_000;
  while (!received && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!received)
    throw new Error("No local DDS loopback message within 10 seconds.");
  console.log("PASS: native addon, message generation, and local DDS pub/sub.");
} finally {
  clearInterval(timer);
  node.destroy();
  rclnodejs.shutdown();
}
