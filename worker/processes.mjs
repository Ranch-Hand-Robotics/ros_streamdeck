import { spawn } from "node:child_process";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

export class Processes {
  constructor(spawnChild = spawn) {
    this.spawn = spawnChild;
    this.items = new Map();
  }

  start(params) {
    const { key } = params;
    if (typeof key !== "string" || !key)
      throw new Error("Process key required.");
    if (this.items.has(key) && this.items.get(key).ended === undefined)
      throw new Error("Process already running for this key.");
    if (
      [...this.items.values()].filter((item) => item.ended === undefined)
        .length >= 16
    ) {
      throw new Error("Managed process limit reached.");
    }
    const args = params.args ?? [];
    if (
      !Array.isArray(args) ||
      !args.every((value) => typeof value === "string" && !value.includes("\0"))
    ) {
      throw new Error("Process arguments must be a string array.");
    }
    const kind = params.kind || "app";
    let command;
    let output;
    if (kind === "record") {
      output = params.output;
      if (
        typeof output !== "string" ||
        !path.isAbsolute(output) ||
        fs.existsSync(output)
      ) {
        throw new Error("Recording output must be an absolute, new directory.");
      }
      if (
        (!Array.isArray(params.topics) || !params.topics.length) &&
        params.allTopics !== true
      ) {
        throw new Error(
          "Select recording topics or explicitly enable allTopics.",
        );
      }
      fs.mkdirSync(path.dirname(output), { recursive: true });
      const disk = fs.statfsSync(path.dirname(output));
      if (disk.bavail * disk.bsize < (params.minFreeBytes ?? 1073741824))
        throw new Error("Insufficient free disk space.");
      command = [
        "python.exe",
        "-u",
        fileURLToPath(new URL("./record_bag.py", import.meta.url)),
        JSON.stringify(params),
      ];
    } else if (kind === "launch") {
      if (!params.package || !params.file)
        throw new Error("Launch package and file are required.");
      command = ["ros2.exe", "launch", params.package, params.file, ...args];
    } else if (kind === "app") {
      const preset = {
        rviz2: ["rviz2.exe"],
        rqt: ["rqt.exe"],
        gazebo: ["gz.exe", "sim"],
      }[params.app || "rviz2"];
      if (!preset) throw new Error("Unknown application preset.");
      command = [...preset, ...args];
    } else throw new Error("Process kind must be app, launch, or record.");
    if (
      !command.every(
        (value) => typeof value === "string" && !value.includes("\0"),
      )
    )
      throw new Error("Invalid process arguments.");
    const root =
      params.logDirectory ||
      path.join(
        process.env.LOCALAPPDATA || homedir(),
        "ros-streamdeck",
        "logs",
      );
    if (!path.isAbsolute(root))
      throw new Error("Log directory must be absolute.");
    fs.mkdirSync(root, { recursive: true });
    const log = path.join(root, `process-${process.pid}-${Date.now()}.log`);
    const fd = fs.openSync(log, "wx");
    let child;
    try {
      child = this.spawn(command[0], command.slice(1), {
        shell: false,
        windowsHide: true,
        stdio: [kind === "record" ? "pipe" : "ignore", fd, fd],
      });
    } finally {
      fs.closeSync(fd);
    }
    const state = {
      process: child,
      kind,
      output,
      log,
      started: Date.now(),
      stopping: false,
    };
    child.stdin?.on("error", () => {});
    child.once("error", (error) => {
      state.error = error.message;
      state.ended = Date.now();
    });
    child.once("exit", () => {
      state.ended = Date.now();
    });
    this.items.set(key, state);
    return this.status(key);
  }

  status(key) {
    const state = this.items.get(key);
    if (!state) return { state: "idle" };
    const exited = state.error || state.ended !== undefined;
    const result = {
      state: exited ? "exited" : state.stopping ? "stopping" : "running",
      kind: state.kind,
      exitCode: state.process.exitCode,
      error: state.error,
      elapsed: Math.floor(((state.ended ?? Date.now()) - state.started) / 1000),
      log: state.log,
    };
    if (state.output) {
      const disk = fs.statfsSync(path.dirname(state.output));
      result.output = state.output;
      result.freeBytes = disk.bavail * disk.bsize;
    }
    return result;
  }

  async stop(key, signal) {
    const state = this.items.get(key);
    if (!state || state.ended !== undefined) return this.status(key);
    if (!state.stopping) {
      if (state.kind === "record") state.process.stdin.end("stop\n");
      else if (process.platform === "win32") {
        // Only this owned PID and its descendants; never force termination.
        const closer = this.spawn(
          "taskkill.exe",
          ["/PID", String(state.process.pid), "/T"],
          {
            shell: false,
            windowsHide: true,
            stdio: "ignore",
          },
        );
        closer.on("error", () => {});
      } else state.process.kill("SIGTERM");
      state.stopping = true;
    }
    while (state.ended === undefined) {
      signal?.throwIfAborted();
      await delay(50, undefined, { signal });
    }
    return this.status(key);
  }

  async close() {
    const signal = AbortSignal.timeout(10000);
    await Promise.allSettled(
      [...this.items]
        .filter(([, state]) => state.kind === "record")
        .map(([key]) => this.stop(key, signal)),
    );
    // Application/launch termination is explicit, never a worker-restart side effect.
  }
}
