import { parseArgs } from "node:util";
import { run, type Settings } from "../src/ros.js";
import { RosWorker } from "../src/worker.js";
import path from "node:path";

const { values } = parseArgs({
  options: {
    manifest: { type: "string" },
    environment: { type: "string" },
    "pixi-exe": { type: "string" },
    rclnodejs: { type: "string" },
    "node-exe": { type: "string" },
  },
});
if (!values.manifest) {
  throw new Error(
    "Usage: npm run doctor -- --manifest <absolute-pixi.toml-path> [--environment <name>] [--pixi-exe <absolute-exe-path>] [--rclnodejs <absolute-package-directory>] [--node-exe <absolute-exe-path>]",
  );
}
const settings: Settings = {
  manifest: values.manifest,
  environment: values.environment,
  pixiExe: values["pixi-exe"],
  rclnodejsPath: values.rclnodejs,
  nodeExe: values["node-exe"],
};
console.log("Testing selected Pixi workspace:", settings);
const result = await run(
  settings,
  {
    executable: "python",
    args: [
      "-c",
      "import os, shutil; print('ROS_DISTRO=' + os.environ.get('ROS_DISTRO', '')); " +
        "[print(x + '=' + str(shutil.which(x))) for x in ['ros2', 'rviz2', 'rqt', 'gz']]; " +
        "assert os.environ.get('ROS_DISTRO'), 'No ROS distribution activated'; assert shutil.which('ros2')",
    ],
  },
  30_000,
);
console.log(result.output);
await run(settings, { executable: "ros2", args: ["--help"] }, 30_000);
console.log("PASS: ros2 CLI starts inside the activated Pixi environment.");
if (values.rclnodejs) {
  const worker = new RosWorker(
    settings,
    path.resolve("worker", "native-worker.mjs"),
  );
  try {
    console.log("Native worker:", await worker.request("ping"));
    console.log(
      "PASS: patched rclnodejs initializes in a Pixi-launched worker.",
    );
  } finally {
    await worker.close();
  }
}
