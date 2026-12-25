import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";

async function inspector(kind, settings = {}) {
  const html = await readFile(
    "com.ranchhandrobotics.ros.sdPlugin\\ui\\settings.html",
    "utf8",
  );
  const fields = new Map(
    [...html.matchAll(/id="([^"]+)"/g)].map((match) => [
      match[1],
      {
        value: "",
        hidden: false,
        disabled: false,
        textContent: "",
        children: [],
        appendChild(child) {
          this.children.push(child);
        },
        replaceChildren() {
          this.children = [];
        },
      },
    ]),
  );
  const sent = [];
  let socket;
  class WebSocket {
    constructor() {
      socket = this;
    }
    send(value) {
      sent.push(JSON.parse(value));
    }
  }
  const context = vm.createContext({
    WebSocket,
    document: {
      getElementById(id) {
        assert.ok(fields.has(id), `Missing UI field ${id}`);
        return fields.get(id);
      },
      createElement() {
        return { value: "", textContent: "" };
      },
    },
  });
  vm.runInContext(
    await readFile(
      "com.ranchhandrobotics.ros.sdPlugin\\ui\\settings.js",
      "utf8",
    ),
    context,
  );
  context.connectElgatoStreamDeckSocket(
    1,
    "inspector",
    "registerPropertyInspector",
    "{}",
    JSON.stringify({
      action: `com.ranchhandrobotics.ros.${kind}`,
      payload: { settings },
    }),
  );
  socket.onopen();
  return {
    html,
    fields,
    sent,
    receive(event, settings) {
      socket.onmessage({
        data: JSON.stringify({ event, payload: { settings } }),
      });
    },
  };
}

test("robot inspector persists shared settings and dropdown selection without per-button connections", async () => {
  const { html, fields, sent, receive } = await inspector("robot");
  assert.ok(sent.some((message) => message.event === "getGlobalSettings"));
  for (const id of ["connectionMode", "manifest", "localConnection"])
    assert.equal(fields.has(id), false);
  for (const id of [
    "native",
    "appLabel",
    "argsLabel",
    "nav2ServiceLabel",
    "connectionOptions",
  ]) {
    assert.equal(fields.get(id).hidden, true, id);
  }
  assert.match(html, /<details id="sharedSettings">/);
  assert.match(html, /<details id="connectionOptions">/);
  assert.equal(fields.get("robotIdLabel").hidden, false);
  receive("didReceiveGlobalSettings", {
    profiles: [{ id: "main", manifest: "D:\\ROS\\pixi.toml" }],
    robots: [
      {
        id: "first",
        label: "First robot",
        mode: "namespace",
        namespace: "/first",
      },
    ],
    defaultProfile: "main",
    selectedRobot: "first",
  });
  assert.equal(fields.get("profile").children[1].value, "main");
  assert.equal(fields.get("robotId").children[1].textContent, "First robot");
  fields.get("saveShared").onclick();
  const saved = sent.find((message) => message.event === "setGlobalSettings");
  assert.equal(saved.payload.profiles[0].manifest, "D:\\ROS\\pixi.toml");
  fields.get("robotId").value = "first";
  fields.get("save").onclick();
  const local = sent.find((message) => message.event === "setSettings");
  assert.equal(local.payload.connectionMode, undefined);
  assert.equal(local.payload.robotId, "first");
  fields.get("robots").value =
    '[{"id":"bad","mode":"domain","domainId":"233"}]';
  const before = sent.length;
  fields.get("saveShared").onclick();
  assert.equal(sent.length, before);
  receive("didReceiveSettings", { manifest: "C:\\ignored\\pixi.toml" });
  fields.get("save").onclick();
  assert.equal(sent.at(-1).payload.manifest, undefined);
});

test("each inspector exposes only its action fields and ignores unrelated saved configuration", async () => {
  const native = ["monitor", "control", "parameter", "process", "workflow"];
  for (const kind of [
    ...native,
    "command",
    "app",
    "stop",
    "reset",
    "environment",
  ]) {
    const { fields, sent } = await inspector(kind, {
      args: ["command", "app"].includes(kind)
        ? '["--help"]'
        : "obsolete invalid args",
      nav2Service:
        kind === "stop" ? "/nav_manager/manage_nodes" : "unrelated manager",
      config: native.includes(kind) ? "{}" : "obsolete invalid config",
      manifest: "C:\\obsolete\\pixi.toml",
    });
    assert.equal(fields.get("native").hidden, !native.includes(kind), kind);
    assert.equal(
      fields.get("argsLabel").hidden,
      !["command", "app"].includes(kind),
      kind,
    );
    assert.equal(fields.get("appLabel").hidden, kind !== "app", kind);
    assert.equal(fields.get("nav2ServiceLabel").hidden, kind !== "stop", kind);
    assert.equal(fields.get("robotIdLabel").hidden, true, kind);
    assert.equal(
      fields.get("operationLabel").hidden,
      !["monitor", "control"].includes(kind),
      kind,
    );
    fields.get("save").onclick();
    const saved = sent.find((message) => message.event === "setSettings");
    assert.ok(
      saved,
      `${kind}: unrelated hidden settings must not block saving`,
    );
    assert.equal(saved.payload.manifest, undefined);
    if (["command", "app"].includes(kind))
      assert.equal(saved.payload.nav2Service, "unrelated manager");
  }
});

test("shared profile overrides update the summary and preserve an unsaved default selection", async () => {
  const { fields, sent, receive } = await inspector("monitor", {
    profile: "other",
  });
  const global = {
    profiles: [
      { id: "main", label: "Main ROS" },
      { id: "other", label: "Other ROS" },
    ],
    defaultProfile: "main",
    robots: [],
    selectedRobot: "",
  };
  receive("didReceiveGlobalSettings", global);
  assert.equal(
    fields.get("connectionSummary").textContent,
    "Connection: Other ROS",
  );
  fields.get("profile").value = "";
  fields.get("profile").onchange();
  assert.equal(
    fields.get("connectionSummary").textContent,
    "Connection: Main ROS",
  );
  receive("didReceiveGlobalSettings", global);
  assert.equal(fields.get("profile").value, "");
  fields.get("save").onclick();
  assert.equal(
    sent.find((message) => message.event === "setSettings").payload.profile,
    "",
  );
});
