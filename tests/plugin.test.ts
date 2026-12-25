import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer, type WebSocket } from "ws";

type Message = {
  event: string;
  uuid?: string;
  context?: string;
  payload?: { title?: string };
};

test(
  "bundled plugin registers and enforces the latch through Stream Deck events",
  {
    timeout: 20_000,
  },
  async (t) => {
    const temporary = await mkdtemp(
      path.join(tmpdir(), "ros-streamdeck-test-"),
    );
    const plugin = "com.ranchhandrobotics.ros.sdPlugin";
    const cwd = path.join(temporary, plugin);
    await mkdir(cwd);
    await copyFile(
      path.join(plugin, "manifest.json"),
      path.join(cwd, "manifest.json"),
    );
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    const messages: Message[] = [];
    let connection: WebSocket | undefined;
    server.on("connection", (socket) => {
      connection = socket;
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString());
        messages.push(message);
        if (message.event === "getGlobalSettings")
          socket.send(
            JSON.stringify({
              event: "didReceiveGlobalSettings",
              context: message.context,
              payload: {
                settings: {
                  profiles: [
                    {
                      id: "main",
                      pixiExe: path.join(temporary, "missing-pixi.exe"),
                      manifest: path.join(temporary, "pixi.toml"),
                    },
                  ],
                  defaultProfile: "main",
                  robots: [],
                  selectedRobot: "",
                },
              },
            }),
          );
      });
    });
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    let output = "";
    const child = spawn(
      process.execPath,
      [
        path.resolve(plugin, "bin", "plugin.js"),
        "-port",
        String(address.port),
        "-pluginUUID",
        "test-plugin",
        "-registerEvent",
        "registerPlugin",
        "-info",
        JSON.stringify({
          application: { version: "7.1", platform: "windows", language: "en" },
          plugin: { uuid: "com.ranchhandrobotics.ros", version: "0.1.0.0" },
          devices: [
            {
              id: "test-device",
              name: "Test",
              type: 0,
              size: { rows: 3, columns: 5 },
            },
          ],
        }),
      ],
      { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (data: Buffer) => {
      output += data.toString();
    });
    child.stderr.on("data", (data: Buffer) => {
      output += data.toString();
    });
    const exited = once(child, "close");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(temporary, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      });
    });

    async function waitFor(predicate: (message: Message) => boolean, from = 0) {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const message = messages.slice(from).find(predicate);
        if (message) return message;
        assert.equal(child.exitCode, null, output);
        await delay(20);
      }
      assert.fail(
        `Missing Stream Deck response. Output: ${output}\n${JSON.stringify(messages)}`,
      );
    }
    function send(event: string, context: string, kind: string) {
      assert.ok(connection);
      connection.send(
        JSON.stringify({
          event,
          context,
          action: `com.ranchhandrobotics.ros.${kind}`,
          device: "test-device",
          payload: {
            controller: "Keypad",
            coordinates: { column: 0, row: 0 },
            state: 0,
            isInMultiAction: false,
            // Never start a real ROS command from this transport integration test.
            settings: {},
          },
        }),
      );
    }
    const title = (context: string, value: string) => (message: Message) =>
      message.event === "setTitle" &&
      message.context === context &&
      message.payload?.title === value;

    assert.equal(
      (await waitFor((message) => message.event === "registerPlugin")).uuid,
      "test-plugin",
    );
    send("willAppear", "reset-key", "reset");
    send("willAppear", "stop-key", "stop");
    send("willAppear", "command-key", "command");
    await waitFor(title("reset-key", "HOLD 2s\nTO UNBLOCK"));
    await waitFor(title("stop-key", "LATCHED\nTARGET CHANGED"));

    let mark = messages.length;
    send("keyDown", "command-key", "command");
    await waitFor(title("command-key", "ERROR\nSee logs"), mark);
    assert.equal(
      messages.slice(mark).some(title("command-key", "RUNNING")),
      false,
    );

    send("keyDown", "reset-key", "reset");
    await delay(2_100);
    send("keyUp", "reset-key", "reset");
    await waitFor(title("reset-key", "LOCAL\nUNBLOCKED"));
    await waitFor(title("stop-key", "SOFT STOP"));

    mark = messages.length;
    send("keyDown", "command-key", "command");
    await waitFor(title("command-key", "RUNNING"), mark);
    await waitFor(title("command-key", "ERROR\nSee logs"), mark);

    mark = messages.length;
    send("keyDown", "stop-key", "stop");
    await waitFor(title("stop-key", "LATCHED\nFAILED"), mark);
    await waitFor(title("reset-key", "HOLD 2s\nTO UNBLOCK"), mark);
    mark = messages.length;
    send("keyDown", "command-key", "command");
    await waitFor(title("command-key", "ERROR\nSee logs"), mark);
    assert.equal(
      messages.slice(mark).some(title("command-key", "RUNNING")),
      false,
    );
  },
);
