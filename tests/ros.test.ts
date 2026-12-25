import assert from "node:assert/strict";
import test from "node:test";
import { appCommand, invocation, parseArgs } from "../src/ros.js";

test("Pixi activation preserves argument boundaries and does not use a shell", () => {
  const call = invocation(
    {
      pixiExe: "C:\\Tools With Spaces\\pixi.exe",
      manifest: "S:\\ROS Workspace\\pixi.toml",
      environment: "custom-ros",
      domainId: "42",
      rmw: "rmw_fastrtps_cpp",
    },
    { executable: "ros2", args: ["topic", "echo", "/a&b", '{"data":"x y"}'] },
    { PATH: "existing", ROS_DOMAIN_ID: "1" },
  );
  assert.deepEqual(call.args, [
    "run",
    "--manifest-path",
    "S:\\ROS Workspace\\pixi.toml",
    "-e",
    "custom-ros",
    "--",
    "ros2",
    "topic",
    "echo",
    "/a&b",
    '{"data":"x y"}',
  ]);
  assert.equal(call.options.shell, false);
  assert.equal(call.options.cwd, "S:\\ROS Workspace");
  assert.equal(call.options.env?.ROS_DOMAIN_ID, "42");
  assert.equal(call.options.env?.RMW_IMPLEMENTATION, "rmw_fastrtps_cpp");
  assert.equal(call.options.env?.PATH, "existing");
});

test("reject malformed settings before starting a process", () => {
  for (const value of ['"node list"', "[1]", "{}", "[null]"]) {
    assert.throws(() => parseArgs(value));
  }
  for (const domainId of ["-1", "233", "1.5", "abc"]) {
    assert.throws(() =>
      invocation({ manifest: "C:\\ROS\\pixi.toml", domainId }, appCommand({})),
    );
  }
  assert.throws(() => invocation({ pixiExe: "pixi.cmd" }, appCommand({})));
  assert.throws(() => invocation({ manifest: "pixi.toml" }, appCommand({})));
  assert.throws(() => appCommand({ app: "arbitrary.exe" }));
});

test("uses PATH without assuming an installation location or environment name", () => {
  const call = invocation(
    { manifest: "D:\\Other ROS\\pixi.toml" },
    { executable: "ros2", args: ["--help"] },
    { PATH: "D:\\Portable Tools" },
  );
  assert.equal(call.executable, "pixi.exe");
  assert.deepEqual(call.args, [
    "run",
    "--manifest-path",
    "D:\\Other ROS\\pixi.toml",
    "--",
    "ros2",
    "--help",
  ]);
  assert.equal(call.options.env?.PATH, "D:\\Portable Tools");
  assert.throws(() => invocation({}, appCommand({})), /workspace manifest/);
});

test("application presets include Gazebo subcommand and explicit argument arrays", () => {
  assert.deepEqual(appCommand({ app: "gazebo", args: '["empty.sdf"]' }), {
    executable: "gz",
    args: ["sim", "empty.sdf"],
  });
  assert.deepEqual(appCommand({ app: "rqt" }), { executable: "rqt", args: [] });
  assert.deepEqual(appCommand({}), { executable: "rviz2", args: [] });
});
