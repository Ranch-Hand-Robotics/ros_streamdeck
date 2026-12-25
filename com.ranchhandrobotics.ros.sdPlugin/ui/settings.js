/* global WebSocket, document */
const fields = [
  "app",
  "args",
  "nav2Service",
  "label",
  "operation",
  "config",
  "profile",
  "robotId",
];
let socket;
let context;
let settings = {};
let shared = {};
let sharedReady = false;
let kind;
const nativeKinds = ["monitor", "control", "process", "workflow", "parameter"];

function showConnection() {
  const robot = (shared.robots || []).find(
    (item) => item.id === shared.selectedRobot,
  );
  const profileId =
    document.getElementById("profile").value || shared.defaultProfile;
  const profile = (shared.profiles || []).find((item) => item.id === profileId);
  document.getElementById("connectionSummary").textContent =
    kind === "reset"
      ? "Plugin-wide software latch"
      : kind === "robot"
        ? `Selected robot: ${robot?.label || robot?.id || "not configured"}`
        : !sharedReady
          ? "Loading shared connection..."
          : profile
            ? `Connection: ${profile.label || profile.id}${robot ? ` / ${robot.label || robot.id}` : ""}`
            : "No shared connection configured. Expand Manage shared connections & robots below.";
}

function fillSelect(id, items, selected, defaultLabel) {
  const select = document.getElementById(id);
  select.replaceChildren();
  const defaultOption = document.createElement("option");
  defaultOption.value = "";
  defaultOption.textContent = defaultLabel;
  select.appendChild(defaultOption);
  for (const item of items) {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.label || item.id;
    select.appendChild(option);
  }
  if (selected && !items.some((item) => item.id === selected)) {
    const missing = document.createElement("option");
    missing.value = selected;
    missing.textContent = `${selected} (missing)`;
    select.appendChild(missing);
  }
  select.value = selected || "";
}

function loadShared(value) {
  const selectedProfile = sharedReady
    ? document.getElementById("profile").value
    : settings.profile;
  const selectedRobot = sharedReady
    ? document.getElementById("robotId").value
    : settings.robotId;
  shared = value || {};
  sharedReady = true;
  for (const field of ["profiles", "robots"]) {
    document.getElementById(field).value = JSON.stringify(
      shared[field] || [],
      null,
      2,
    );
  }
  for (const field of ["defaultProfile", "selectedRobot"])
    document.getElementById(field).value = shared[field] || "";
  fillSelect(
    "profile",
    shared.profiles || [],
    selectedProfile,
    "Default profile",
  );
  fillSelect(
    "robotId",
    shared.robots || [],
    selectedRobot,
    "Cycle robots on press",
  );
  document.getElementById("saveShared").disabled = false;
  showConnection();
}

function load(value) {
  settings = value;
  for (const name of fields) {
    document.getElementById(name).value =
      settings[name] || (name === "app" ? "rviz2" : "");
  }
  if (sharedReady) {
    fillSelect(
      "profile",
      shared.profiles || [],
      settings.profile,
      "Default profile",
    );
    fillSelect(
      "robotId",
      shared.robots || [],
      settings.robotId,
      "Cycle robots on press",
    );
  }
  showConnection();
}

function connectElgatoStreamDeckSocket(
  port,
  uuid,
  registerEvent,
  _info,
  action,
) {
  context = uuid;
  const actionInfo = JSON.parse(action);
  kind = actionInfo.action.split(".").pop();
  document.getElementById("robotIdLabel").hidden = kind !== "robot";
  document.getElementById("appLabel").hidden = kind !== "app";
  document.getElementById("argsLabel").hidden = !["command", "app"].includes(
    kind,
  );
  document.getElementById("nav2ServiceLabel").hidden = kind !== "stop";
  document.getElementById("stopWarning").hidden = !["stop", "reset"].includes(
    kind,
  );
  document.getElementById("connectionOptions").hidden = [
    "reset",
    "robot",
  ].includes(kind);
  document.getElementById("save").hidden = kind === "reset";
  document.getElementById("actionHelp").textContent =
    {
      reset:
        "Hold for two seconds, then release. No robot enable/reset command is sent.",
      environment:
        "Press the key to check your shared ROS environment. No per-button setup is required.",
      robot:
        "Cycle the shared robot list, or choose a specific robot. Switching re-latches controls.",
      stop: "Immediately latches local controls and requests Nav2 lifecycle pause.",
    }[kind] ||
    "Only this action's settings are shown. Shared setup is managed below.";
  const modes =
    {
      monitor: ["topic", "graph", "parameter", "lifecycle"],
      control: ["service", "goal", "parameter.set", "lifecycle.set"],
    }[kind] || [];
  const operation = document.getElementById("operation");
  for (const mode of modes) {
    const option = document.createElement("option");
    option.value = mode;
    option.textContent = mode;
    operation.appendChild(option);
  }
  document.getElementById("native").hidden = !nativeKinds.includes(kind);
  document.getElementById("operationLabel").hidden = !modes.length;
  load(actionInfo.payload.settings || {});
  if (!operation.value && modes.length) operation.value = modes[0];
  socket = new WebSocket(`ws://127.0.0.1:${port}`);
  socket.onopen = () => {
    socket.send(JSON.stringify({ event: registerEvent, uuid }));
    socket.send(JSON.stringify({ event: "getGlobalSettings", context }));
    document.getElementById("save").disabled = false;
    document.getElementById("status").textContent = "Ready.";
  };
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.event === "didReceiveSettings") load(message.payload.settings);
    if (message.event === "didReceiveGlobalSettings")
      loadShared(message.payload.settings);
  };
  socket.onclose = () => {
    document.getElementById("save").disabled = true;
    document.getElementById("saveShared").disabled = true;
    document.getElementById("status").textContent = "Disconnected.";
  };

  document.getElementById("profile").onchange = showConnection;
  document.getElementById("saveShared").onclick = () => {
    try {
      if (!sharedReady) throw new Error("Waiting for shared settings.");
      const next = { ...shared };
      for (const field of ["profiles", "robots"]) {
        next[field] = JSON.parse(document.getElementById(field).value || "[]");
        if (!Array.isArray(next[field]) || next[field].length > 32)
          throw new Error(`${field} must be an array of at most 32 entries.`);
        const ids = new Set();
        for (const item of next[field]) {
          if (
            !item ||
            typeof item !== "object" ||
            typeof item.id !== "string" ||
            !/^[A-Za-z0-9_-]+$/.test(item.id) ||
            ids.has(item.id)
          )
            throw new Error("Entries need unique IDs.");
          ids.add(item.id);
          if (field === "profiles") {
            for (const key of [
              "pixiExe",
              "manifest",
              "environment",
              "domainId",
              "rmw",
              "rclnodejsPath",
              "nodeExe",
            ]) {
              if (item[key] !== undefined && typeof item[key] !== "string")
                throw new Error(`${key} must be text.`);
            }
            if (
              item.domainId &&
              (!/^\d+$/.test(item.domainId) || Number(item.domainId) > 232)
            )
              throw new Error("Domain must be 0-232.");
          } else {
            if (!["namespace", "domain"].includes(item.mode))
              throw new Error("Robot mode must be namespace or domain.");
            if (
              item.mode === "domain" &&
              (typeof item.domainId !== "string" ||
                !/^\d+$/.test(item.domainId) ||
                Number(item.domainId) > 232)
            )
              throw new Error("Robot domainId must be text from 0 to 232.");
            if (
              item.mode === "namespace" &&
              item.namespace &&
              item.namespace !== "/" &&
              (typeof item.namespace !== "string" ||
                !/^\/?[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z_][A-Za-z0-9_]*)*\/?$/.test(
                  item.namespace,
                ))
            )
              throw new Error("Invalid ROS namespace.");
          }
        }
      }
      for (const field of ["defaultProfile", "selectedRobot"]) {
        const list = next[field === "defaultProfile" ? "profiles" : "robots"];
        next[field] =
          document.getElementById(field).value.trim() || list[0]?.id || "";
        if (next[field] && !list.some((item) => item.id === next[field]))
          throw new Error(`Unknown ${field}.`);
      }
      socket.send(
        JSON.stringify({ event: "setGlobalSettings", context, payload: next }),
      );
      document.getElementById("status").textContent =
        "Shared settings sent; controls will re-latch.";
    } catch (error) {
      document.getElementById("status").textContent = String(error);
    }
  };
}

document.getElementById("save").onclick = () => {
  try {
    const next = { ...settings };
    const visibleFields = [
      ...(!["reset", "robot"].includes(kind) ? ["profile"] : []),
      ...(nativeKinds.includes(kind) ? ["label", "operation", "config"] : []),
      ...(kind === "app" ? ["app", "args"] : []),
      ...(kind === "command" ? ["args"] : []),
      ...(kind === "stop" ? ["nav2Service"] : []),
      ...(kind === "robot" ? ["robotId"] : []),
    ];
    for (const name of visibleFields) {
      next[name] = document.getElementById(name).value.trim();
    }
    for (const name of [
      "connectionMode",
      "pixiExe",
      "manifest",
      "environment",
      "domainId",
      "rmw",
      "rclnodejsPath",
      "nodeExe",
    ])
      delete next[name];
    for (const name of visibleFields.filter((field) =>
      ["args"].includes(field),
    )) {
      const value = JSON.parse(next[name] || "[]");
      if (!Array.isArray(value) || !value.every((x) => typeof x === "string")) {
        throw new Error(`${name} must be a JSON string array.`);
      }
    }
    if (nativeKinds.includes(kind)) {
      const config = JSON.parse(next.config || "{}");
      if (!config || Array.isArray(config) || typeof config !== "object") {
        throw new Error("Configuration must be a JSON object.");
      }
    }
    socket.send(
      JSON.stringify({ event: "setSettings", context, payload: next }),
    );
    settings = next;
    document.getElementById("status").textContent = "Settings sent.";
  } catch (error) {
    document.getElementById("status").textContent = String(error);
  }
};
