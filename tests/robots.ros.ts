import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { invocation, type Settings } from "../src/ros.js";
import { streamDeckMock } from "./helpers/streamdeck.js";

test(
  "shared robot selector refreshes native monitors across namespaces and domains",
  { timeout: 90000 },
  async (t) => {
    const settings: Settings = {
      manifest: process.env.ROS_STREAMDECK_TEST_MANIFEST,
      environment: process.env.ROS_STREAMDECK_TEST_ENVIRONMENT,
      pixiExe: process.env.ROS_STREAMDECK_TEST_PIXI,
      rclnodejsPath: process.env.ROS_STREAMDECK_TEST_RCLNODEJS,
      nodeExe: process.execPath,
      domainId: "93",
    };
    assert.ok(
      settings.manifest && settings.rclnodejsPath,
      "Select explicit ROS fixture installation paths.",
    );
    const root = await mkdtemp(path.join(tmpdir(), "ros-robots-"));
    const fixtures: {
      child: ReturnType<typeof spawn>;
      closed: Promise<unknown>;
      name?: string;
    }[] = [];
    let deck: Awaited<ReturnType<typeof streamDeckMock>> | undefined;
    t.after(async () => {
      if (deck) await deck.close();
      for (const fixture of fixtures) fixture.child.stdin?.end();
      await Promise.all(fixtures.map((fixture) => fixture.closed));
      await delay(500);
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    });
    for (const [namespace, domainId, value] of [
      ["/deck_left", "93", "0.11"],
      ["/deck_right", "93", "0.22"],
      ["", "94", "0.33"],
    ]) {
      const call = invocation(
        { ...settings, domainId },
        {
          executable: process.execPath,
          args: [
            path.resolve("tests", "fixtures", "ros-fixture.mjs"),
            settings.rclnodejsPath,
            namespace,
            value,
          ],
        },
      );
      const child = spawn(call.executable, call.args, {
        ...call.options,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const fixture = { child, closed: once(child, "close"), name: "" };
      fixtures.push(fixture);
      await new Promise<void>((resolve, reject) => {
        let output = "";
        child.stderr?.on("data", (data: Buffer) => {
          output += data.toString();
        });
        const timer = setTimeout(
          () => reject(new Error(output || "Fixture startup timed out.")),
          15000,
        );
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("exit", () => {
          clearTimeout(timer);
          reject(new Error(output || "Fixture exited."));
        });
        createInterface({ input: child.stdout! }).on("line", (line) => {
          if (line.startsWith("ROS_FIXTURE_READY:")) {
            fixture.name = JSON.parse(
              line.slice("ROS_FIXTURE_READY:".length),
            ).name;
            clearTimeout(timer);
            resolve();
          }
        });
      });
    }
    deck = await streamDeckMock(root, {
      profiles: [{ ...settings, id: "main" }],
      defaultProfile: "main",
      robots: [
        { id: "left", mode: "namespace", namespace: "/deck_left" },
        { id: "right", mode: "namespace", namespace: "/deck_right" },
        { id: "remote", mode: "domain", domainId: "94" },
      ],
      selectedRobot: "left",
    });
    deck.add("selector", "robot", {});
    deck.add("monitor", "monitor", {
      label: "ROBOT VALUE",
      config: JSON.stringify({
        topic: "value",
        type: "std_msgs/msg/Float64",
        field: "data",
        digits: 2,
      }),
    });
    await deck.title("monitor", "ROBOT VALUE\n0.11");
    deck.add("goal", "control", {
      operation: "goal",
      config: JSON.stringify({
        name: `/deck_left/${fixtures[0].name}/fibonacci`,
        type: "example_interfaces/action/Fibonacci",
        goal: { order: 1000 },
      }),
    });
    await deck.title("goal", "ROS CONTROL\nREADY");
    deck.add("reset", "reset", {});
    deck.send("reset", "keyDown");
    await delay(2100);
    deck.send("reset", "keyUp");
    await deck.title("reset", "LOCAL\nUNBLOCKED");
    deck.send("goal", "keyDown");
    await deck.title("goal", "GOAL\nACCEPTED");
    for (const value of ["0.22", "0.33", "0.11"]) {
      const mark = deck.messages.length;
      deck.send("selector", "keyDown");
      await deck.title("monitor", `ROBOT VALUE\n${value}`, mark);
      if (value === "0.22") {
        const cancelMark = deck.messages.length;
        deck.send("goal", "keyDown");
        await deck.title("goal", "CANCEL\nACKNOWLEDGED", cancelMark);
      }
    }
  },
);
