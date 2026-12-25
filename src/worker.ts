import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { invocation, type Settings } from "./ros.js";

export const FRAME_PREFIX = "ROS_STREAMDECK_V1:";
export type WorkerEvent = { event: string; key?: string; value?: unknown };
export type Requester = {
  request(
    op: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown>;
};

export class RosWorker extends EventEmitter implements Requester {
  private readonly child: ChildProcess;
  private readonly pending = new Map<
    string,
    {
      op: string;
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private sequence = 0;
  private stopped = false;
  private output = "";
  private readonly closed: Promise<void>;
  lastHeartbeat = 0;

  constructor(
    settings: Settings,
    script = fileURLToPath(
      new URL("./worker/native-worker.mjs", import.meta.url),
    ),
    spawnChild: typeof spawn = spawn,
  ) {
    super();
    if (
      !settings.rclnodejsPath ||
      !path.win32.isAbsolute(settings.rclnodejsPath)
    ) {
      throw new Error(
        "Select an absolute path to the built rclnodejs package directory.",
      );
    }
    const nodeExe = settings.nodeExe || process.execPath;
    if (
      !path.win32.isAbsolute(nodeExe) ||
      path.win32.extname(nodeExe).toLowerCase() !== ".exe"
    ) {
      throw new Error("Node executable must be an absolute .exe path.");
    }
    const call = invocation(settings, {
      executable: nodeExe,
      args: [script, settings.rclnodejsPath, settings.namespace || ""],
    });
    this.child = spawnChild(call.executable, call.args, {
      ...call.options,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.closed = new Promise((resolve) =>
      this.child.once("close", () => resolve()),
    );
    this.child.stderr?.on("data", (chunk: Buffer) => {
      this.output = (this.output + chunk.toString()).slice(-8192);
    });
    this.child.stdin?.on("error", () => this.disconnect("Worker input closed"));
    if (this.child.stdout) {
      const lines = createInterface({ input: this.child.stdout });
      lines.on("line", (line) => this.receive(line));
    }
    this.child.once("error", (error) =>
      this.disconnect(
        `Could not launch Pixi worker. Check PATH/executable and workspace settings: ${error.message}`,
      ),
    );
    this.child.once("exit", (code) =>
      this.disconnect(`Worker exited (${code}): ${this.output}`),
    );
  }

  get connected(): boolean {
    return (
      !this.stopped &&
      this.lastHeartbeat > 0 &&
      Date.now() - this.lastHeartbeat < 4000
    );
  }

  request(
    op: string,
    params: Record<string, unknown> = {},
    timeoutMs = 12_000,
  ): Promise<unknown> {
    if (this.stopped)
      return Promise.reject(
        new Error(
          "Worker disconnected; reconnect explicitly. Operations are never replayed.",
        ),
      );
    if (this.pending.size >= 128)
      return Promise.reject(new Error("Too many pending worker requests."));
    const id = String(++this.sequence);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 305000) {
      return Promise.reject(
        new Error("Worker deadline must be between 100 and 305000ms."),
      );
    }
    const duration = timeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `${op}: worker deadline exceeded; operation outcome is unknown. It was not retried.`,
          ),
        );
      }, duration);
      this.pending.set(id, { op, resolve, reject, timer });
      let line: string;
      try {
        line =
          JSON.stringify({
            v: 1,
            id,
            op,
            params: {
              ...params,
              timeoutMs:
                params.timeoutMs ??
                Math.max(100, Math.min(duration - 50, 300000)),
            },
          }) + "\n";
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
        return;
      }
      if (Buffer.byteLength(line) > 262144) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("Worker request exceeds the IPC size limit."));
        return;
      }
      this.child.stdin?.write(line, (error) => {
        if (error) this.disconnect(error.message);
      });
    });
  }

  private receive(line: string): void {
    if (!line.startsWith(FRAME_PREFIX) || line.length > 262200) return;
    try {
      const frame = JSON.parse(line.slice(FRAME_PREFIX.length));
      if (frame.v !== 1) return;
      if (typeof frame.event === "string") {
        if (frame.event === "heartbeat") this.lastHeartbeat = Date.now();
        this.emit("event", frame as WorkerEvent);
      } else {
        const request = this.pending.get(frame.id);
        if (!request) return;
        this.pending.delete(frame.id);
        clearTimeout(request.timer);
        if (frame.ok === true) request.resolve(frame.result);
        else
          request.reject(
            new Error(
              `${request.op}: ${String(frame.error || "ROS operation failed")}`,
            ),
          );
      }
    } catch {
      // ROS/native logs are not IPC; malformed frames never complete a request.
    }
  }

  private disconnect(reason: string): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(reason));
    }
    this.pending.clear();
    this.emit("disconnect", reason);
  }

  async close(): Promise<void> {
    this.child.stdin?.end();
    this.disconnect("Worker closed");
    await this.closed;
  }
}

export class WorkerPool {
  private readonly workers = new Map<string, RosWorker>();

  get(settings: Settings): RosWorker {
    const call = invocation(settings, {
      executable: settings.nodeExe || process.execPath,
      args: [],
    });
    const identity = JSON.stringify([
      call.executable.toLowerCase(),
      settings.manifest?.toLowerCase(),
      settings.environment || "",
      call.options.env?.ROS_DOMAIN_ID || "",
      call.options.env?.RMW_IMPLEMENTATION || "",
      settings.rclnodejsPath?.toLowerCase(),
      settings.nodeExe?.toLowerCase() || process.execPath,
      settings.namespace || "",
    ]);
    let worker = this.workers.get(identity);
    if (!worker) {
      if (this.workers.size >= 8)
        throw new Error(
          "At most eight ROS environment profiles can be active.",
        );
      worker = new RosWorker(settings);
      this.workers.set(identity, worker);
      const current = worker;
      worker.once("disconnect", () => {
        if (this.workers.get(identity) === current)
          this.workers.delete(identity);
      });
    }
    return worker;
  }

  async close(): Promise<void> {
    const closing = [...this.workers.values()].map((worker) => worker.close());
    this.workers.clear();
    await Promise.allSettled(closing);
  }

  retireUnused(keep: Set<RosWorker>): void {
    for (const [identity, worker] of this.workers) {
      if (keep.has(worker)) continue;
      this.workers.delete(identity);
      void worker.close().catch(() => {});
    }
  }
}
