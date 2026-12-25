import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer, type WebSocket } from "ws";
import type { Settings } from "../../src/ros.js";

type Message = {
  event: string;
  context?: string;
  payload?: Record<string, unknown>;
};

export async function streamDeckMock(
  root: string,
  initialSettings: Record<string, unknown> = {},
) {
  const plugin = "com.ranchhandrobotics.ros.sdPlugin";
  const cwd = path.join(root, plugin);
  await mkdir(cwd, { recursive: true });
  await copyFile(
    path.join(plugin, "manifest.json"),
    path.join(cwd, "manifest.json"),
  );
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const messages: Message[] = [];
  let socket: WebSocket;
  server.on("connection", (connection) => {
    socket = connection;
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString());
      messages.push(message);
      if (
        message.event === "getGlobalSettings" ||
        message.event === "setGlobalSettings"
      ) {
        if (message.event === "setGlobalSettings")
          globalSettings = message.payload;
        socket.send(
          JSON.stringify({
            event: "didReceiveGlobalSettings",
            context: message.context,
            payload: { settings: globalSettings },
          }),
        );
      }
    });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const child = spawn(
    process.execPath,
    [
      path.resolve(plugin, "bin", "plugin.js"),
      "-port",
      String(address.port),
      "-pluginUUID",
      "integration-plugin",
      "-registerEvent",
      "registerPlugin",
      "-info",
      JSON.stringify({
        application: { version: "7.1", platform: "windows", language: "en" },
        plugin: { uuid: "com.ranchhandrobotics.ros", version: "0.1.0.0" },
        devices: [
          {
            id: "fixture-device",
            name: "Fixture",
            type: 0,
            size: { rows: 3, columns: 5 },
          },
        ],
      }),
    ],
    { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const closed = once(child, "close");
  const settings = new Map<string, Settings>();
  let globalSettings: Record<string, unknown> = initialSettings;
  const kinds = new Map<string, string>();
  async function wait(predicate: (message: Message) => boolean, from = 0) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const match = messages.slice(from).find(predicate);
      if (match) return match;
      assert.equal(child.exitCode, null, output);
      await delay(25);
    }
    assert.fail(
      `Missing Stream Deck message: ${output}\n${JSON.stringify(messages.slice(-20))}`,
    );
  }
  await wait((message) => message.event === "registerPlugin");
  return {
    messages,
    globals(value: Record<string, unknown>) {
      globalSettings = value;
      socket.send(
        JSON.stringify({
          event: "didReceiveGlobalSettings",
          payload: { settings: value },
        }),
      );
    },
    wait,
    add(id: string, kind: string, config: Settings, dial = false) {
      settings.set(id, config);
      kinds.set(id, kind);
      this.send(id, "willAppear", {}, dial);
    },
    send(
      id: string,
      event: string,
      payload: Record<string, unknown> = {},
      dial = false,
    ) {
      socket.send(
        JSON.stringify({
          event,
          context: id,
          action: `com.ranchhandrobotics.ros.${kinds.get(id)}`,
          device: "fixture-device",
          payload: {
            controller: dial ? "Encoder" : "Keypad",
            coordinates: { column: 0, row: 0 },
            state: 0,
            isInMultiAction: false,
            settings: settings.get(id),
            ...payload,
          },
        }),
      );
    },
    title(id: string, value: string, from = 0) {
      return wait(
        (message) =>
          message.event === "setTitle" &&
          message.context === id &&
          message.payload?.title === value,
        from,
      );
    },
    feedback(id: string, value: string, from = 0) {
      return wait(
        (message) =>
          message.event === "setFeedback" &&
          message.context === id &&
          message.payload?.value === value,
        from,
      );
    },
    async close() {
      child.kill();
      await closed;
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
