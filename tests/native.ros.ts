import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { object } from "../src/controls.js";
import { invocation, run, type Settings } from "../src/ros.js";
import { RosWorker, type WorkerEvent } from "../src/worker.js";
import { streamDeckMock } from "./helpers/streamdeck.js";

const settings: Settings = {
  manifest: process.env.ROS_STREAMDECK_TEST_MANIFEST,
  environment: process.env.ROS_STREAMDECK_TEST_ENVIRONMENT,
  pixiExe: process.env.ROS_STREAMDECK_TEST_PIXI,
  rclnodejsPath: process.env.ROS_STREAMDECK_TEST_RCLNODEJS,
  nodeExe: process.execPath,
  domainId: "93",
};

test(
  "native worker and bundled plugin operate together on isolated ROS fixtures",
  {
    timeout: 90000,
  },
  async (t) => {
    assert.ok(
      settings.manifest && settings.rclnodejsPath,
      "Set ROS_STREAMDECK_TEST_MANIFEST and ROS_STREAMDECK_TEST_RCLNODEJS explicitly.",
    );
    const root = await mkdtemp(path.join(tmpdir(), "ros-streamdeck-native-"));
    const call = invocation(settings, {
      executable: process.execPath,
      args: [
        path.resolve("tests", "fixtures", "ros-fixture.mjs"),
        settings.rclnodejsPath,
      ],
    });
    const fixture = spawn(call.executable, call.args, {
      ...call.options,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const fixtureClosed = once(fixture, "close");
    let fixtureOutput = "";
    fixture.stderr.on("data", (data: Buffer) => {
      fixtureOutput += data.toString();
    });
    const ready = new Promise<{ name: string; prefix: string }>(
      (resolve, reject) => {
        const lines = createInterface({ input: fixture.stdout });
        const timeout = setTimeout(
          () => reject(new Error(fixtureOutput || "Fixture did not start.")),
          15000,
        );
        lines.on("line", (line) => {
          if (line.startsWith("ROS_FIXTURE_READY:")) {
            clearTimeout(timeout);
            resolve(JSON.parse(line.slice("ROS_FIXTURE_READY:".length)));
          } else fixtureOutput += line + "\n";
        });
        fixture.once("error", reject);
        fixture.once("exit", () => {
          clearTimeout(timeout);
          reject(
            new Error(fixtureOutput || "Fixture exited before it was ready."),
          );
        });
      },
    );
    const worker = new RosWorker(
      settings,
      path.resolve(
        "com.ranchhandrobotics.ros.sdPlugin",
        "bin",
        "worker",
        "native-worker.mjs",
      ),
    );
    let deck: Awaited<ReturnType<typeof streamDeckMock>> | undefined;
    const events: WorkerEvent[] = [];
    worker.on("event", (event: WorkerEvent) => events.push(event));
    t.after(async () => {
      if (fixtureOutput) t.diagnostic(fixtureOutput);
      if (deck) await deck.close();
      await worker.close();
      fixture.stdin.end();
      await fixtureClosed;
      // Let the plugin-owned native worker observe stdin EOF and finish shutdown.
      await delay(500);
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    });
    const { name, prefix } = await ready;
    assert.equal(object(await worker.request("ping")).transport, "rclnodejs");
    await worker.request("subscribe", {
      key: "value",
      topic: `${prefix}/value`,
      type: "std_msgs/msg/Float64",
      field: "data",
    });
    const until = async (check: () => boolean | Promise<boolean>) => {
      const deadline = Date.now() + 10000;
      let matched = await check();
      while (!matched && Date.now() < deadline) {
        await delay(25);
        matched = await check();
      }
      assert.ok(matched, fixtureOutput);
    };
    await until(() =>
      events.some((event) => event.event === "sample" && event.value === 0.82),
    );
    await until(
      async () =>
        (
          object(await worker.request("graph", { expectedNodes: [`/${name}`] }))
            .missing as string[]
        ).length === 0,
    );

    const service = {
      name: `${prefix}/add`,
      type: "example_interfaces/srv/AddTwoInts",
      request: { a: 7, b: 9 },
    };
    assert.equal(object(await worker.request("service", service)).sum, 16);
    const parameter = { node: `/${name}`, name: "gain" };
    assert.equal(await worker.request("parameter.get", parameter), 1);
    await worker.request("parameter.set", { ...parameter, value: 1.5 });
    assert.equal(await worker.request("parameter.get", parameter), 1.5);
    await worker.request("parameter.set", {
      node: `/${name}`,
      name: "count",
      value: 3,
    });
    assert.equal(
      await worker.request("parameter.get", {
        node: `/${name}`,
        name: "count",
      }),
      3,
    );
    await assert.rejects(
      worker.request("parameter.set", { ...parameter, value: "invalid" }),
    );
    await assert.rejects(
      worker.request("lifecycle.set", {
        node: `/${name}`,
        transition: "activate",
      }),
      /rejected/,
    );
    await worker.request("lifecycle.set", {
      node: `/${name}`,
      transition: "configure",
    });
    await worker.request("lifecycle.set", {
      node: `/${name}`,
      transition: "activate",
    });
    assert.equal(
      object(
        object(await worker.request("lifecycle.get", { node: `/${name}` }))
          .current_state,
      ).label,
      "active",
    );

    const goal = {
      key: "fibonacci",
      name: `${prefix}/fibonacci`,
      type: "example_interfaces/action/Fibonacci",
      goal: { order: 10 },
    };
    assert.equal(object(await worker.request("goal", goal)).accepted, true);
    const result = object(await worker.request("result", { key: goal.key }));
    assert.equal((result.sequence as unknown[]).length, 10);
    assert.ok(events.some((event) => event.event === "feedback"));
    await worker.request("goal", { ...goal, goal: { order: 100 } });
    assert.equal(
      object(await worker.request("cancel", { key: goal.key })).acknowledged,
      true,
    );
    await assert.rejects(
      worker.request("result", { key: goal.key }),
      /status 5/,
    );
    await worker.request("wait", {
      topic: `${prefix}/value`,
      type: "std_msgs/msg/Float64",
      field: "data",
      equals: 0.82,
    });

    const recording = {
      key: "bag",
      kind: "record",
      output: path.join(root, "bag"),
      topics: [`${prefix}/value`],
      logDirectory: path.join(root, "logs"),
      minFreeBytes: 1048576,
    };
    const recordingProcess = object(
      await worker.request("process.start", recording),
    );
    await assert.rejects(
      worker.request("process.start", recording),
      /already running/,
    );
    await until(async () =>
      (await readFile(String(recordingProcess.log), "utf8")).includes(
        `Subscribed to topic '${prefix}/value'`,
      ),
    );
    await delay(2000);
    const stopped = object(
      await worker.request("process.stop", { key: "bag" }, 20000),
    );
    assert.equal(
      stopped.exitCode,
      0,
      await readFile(String(recordingProcess.log), "utf8"),
    );
    assert.ok(existsSync(path.join(recording.output, "metadata.yaml")));
    await run(
      settings,
      {
        executable: "python.exe",
        args: [
          "-c",
          "import rosbag2_py,sys; assert rosbag2_py.Info().read_metadata(sys.argv[1], 'sqlite3').message_count > 0",
          recording.output,
        ],
      },
      10000,
    );

    deck = await streamDeckMock(root, {
      profiles: [{ ...settings, id: "main" }],
      defaultProfile: "main",
      robots: [],
      selectedRobot: "",
    });
    deck.add("monitor", "monitor", {
      ...settings,
      label: "VALUE",
      config: JSON.stringify({
        topic: `${prefix}/value`,
        type: "std_msgs/msg/Float64",
        field: "data",
        digits: 2,
        staleMs: 500,
      }),
    });
    deck.add("control", "control", {
      ...settings,
      operation: "service",
      config: JSON.stringify(service),
    });
    deck.add("reset", "reset", settings);
    deck.add("stop", "stop", settings);
    await deck.title("monitor", "VALUE\n0.82");
    let mark = deck.messages.length;
    deck.send("control", "keyDown");
    await deck.title("control", "ERROR\nSee logs", mark);
    assert.equal(
      deck.messages
        .slice(mark)
        .some((message) => message.payload?.title === "PENDING"),
      false,
    );
    deck.send("reset", "keyDown");
    await delay(2100);
    deck.send("reset", "keyUp");
    await deck.title("reset", "LOCAL\nUNBLOCKED");
    deck.send("control", "keyDown");
    await deck.title("control", "RESPONSE\nRECEIVED");
    deck.add("invalid-goal", "control", {
      ...settings,
      operation: "goal",
      config: JSON.stringify({ ...goal, goal: { order: "invalid" } }),
    });
    await deck.title("invalid-goal", "ROS CONTROL\nREADY");
    deck.send("invalid-goal", "keyDown");
    await deck.title("invalid-goal", "ERROR\nSee logs");
    mark = deck.messages.length;
    deck.send("invalid-goal", "keyDown");
    await deck.title("invalid-goal", "PENDING", mark);
    await deck.title("invalid-goal", "ERROR\nSee logs", mark);
    deck.add(
      "dial",
      "parameter",
      {
        ...settings,
        config: JSON.stringify({ ...parameter, min: 0, max: 3, step: 0.1 }),
      },
      true,
    );
    await deck.feedback("dial", "1.5");
    deck.send("dial", "dialRotate", { ticks: 3 }, true);
    await deck.feedback("dial", "1.8");
    assert.equal(
      await worker.request("parameter.get", parameter),
      1.5,
      "Rotation must not publish.",
    );
    deck.send("dial", "dialDown", {}, true);
    await deck.feedback("dial", "1.8", mark);
    await until(() =>
      deck!.messages.some(
        (message) =>
          message.event === "setFeedback" &&
          message.payload?.title === "READBACK",
      ),
    );
    assert.equal(await worker.request("parameter.get", parameter), 1.8);
    deck.add("workflow", "workflow", {
      ...settings,
      config: JSON.stringify({
        steps: [
          { op: "parameter.set", params: { ...parameter, value: 2 } },
          {
            op: "wait",
            params: {
              topic: `${prefix}/value`,
              type: "std_msgs/msg/Float64",
              field: "data",
              equals: 0.82,
            },
          },
        ],
      }),
    });
    deck.send("workflow", "keyDown");
    await deck.title("workflow", "WORKFLOW\nCOMPLETED");
    assert.equal(await worker.request("parameter.get", parameter), 2);
    mark = deck.messages.length;
    deck.send("stop", "keyDown");
    await deck.title("stop", "LATCHED\nFAILED", mark);
    deck.send("control", "keyDown");
    await deck.title("control", "ERROR\nSee logs", mark);
    fixture.stdin.write(JSON.stringify({ paused: true }) + "\n");
    await deck.title("monitor", "VALUE\nSTALE");
  },
);
