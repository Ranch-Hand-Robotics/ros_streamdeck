import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Processes } from "./processes.mjs";

export const PREFIX = "ROS_STREAMDECK_V1:";
export const MAX_FRAME = 262144;

export function encode(value) {
  return JSON.stringify(value, (_key, item) => {
    if (typeof item === "bigint") {
      const number = Number(item);
      return Number.isSafeInteger(number) ? number : item.toString();
    }
    if (ArrayBuffer.isView(item)) return Array.from(item);
    return item;
  });
}

export function fieldValue(value, field = "") {
  for (const part of field ? field.split(".") : []) {
    if (!Object.hasOwn(value ?? {}, part)) {
      throw new Error(`Missing message field: ${field}`);
    }
    value = value[part];
  }
  return value;
}

function text(value, name) {
  if (typeof value !== "string" || !value || value.includes("\0")) {
    throw new Error(`${name} must be a nonempty string.`);
  }
  return value;
}

export function integer64(value, unsigned = false) {
  if (
    (typeof value === "number" && !Number.isSafeInteger(value)) ||
    (typeof value === "string" && !/^-?\d+$/.test(value)) ||
    !["number", "string", "bigint"].includes(typeof value)
  )
    throw new Error(
      "64-bit integers require a safe integer or a decimal string.",
    );
  const result = BigInt(value);
  const min = unsigned ? 0n : -(1n << 63n);
  const max = unsigned ? (1n << 64n) - 1n : (1n << 63n) - 1n;
  if (result < min || result > max)
    throw new Error("64-bit integer is out of range.");
  return result;
}

export function messageFromJson(ros, Message, values) {
  if (values instanceof Message) return values;
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    throw new Error("ROS request/goal must be a JSON object.");
  }
  const fields = new Map(
    Message.ROSMessageDef.fields.map((field) => [field.name, field.type]),
  );
  const converted = {};
  for (const [name, value] of Object.entries(values)) {
    const type = fields.get(name);
    if (!type) throw new Error(`Unknown ROS field: ${name}`);
    const convert = (item) => {
      if (type.type === "int64" || type.type === "uint64")
        return integer64(item, type.type === "uint64");
      if (!type.isPrimitiveType) {
        return messageFromJson(
          ros,
          ros.require(`${type.pkgName}/msg/${type.type}`),
          item,
        ).toPlainObject(false);
      }
      return item;
    };
    if (type.isArray && !Array.isArray(value) && !ArrayBuffer.isView(value)) {
      throw new Error(`${name} must be an array.`);
    }
    converted[name] = type.isArray
      ? Array.from(value, convert)
      : convert(value);
  }
  return new Message(converted);
}

async function available(check, signal) {
  while (!check()) {
    signal.throwIfAborted();
    await delay(50, undefined, { signal });
  }
  signal.throwIfAborted();
}

export class NativeWorker {
  constructor(ros, node, send, processes = new Processes()) {
    this.ros = ros;
    this.node = node;
    this.send = send;
    this.processes = processes;
    this.requests = new Map();
    this.subscriptions = new Map();
    this.clients = new Map();
    this.actionClients = new Map();
    this.goals = new Map();
    this.closed = false;
  }

  event(event, key, value) {
    this.send({ event, key, value });
  }

  async handle(message) {
    const id = message?.id;
    if (this.closed) return;
    if (message?.v !== 1 || typeof id !== "string" || !id) {
      this.send({ id, ok: false, error: "Unsupported IPC envelope." });
      return;
    }
    if (this.requests.has(id) || this.requests.size >= 128) {
      this.send({
        id,
        ok: false,
        error: "Duplicate request or request limit reached.",
      });
      return;
    }
    const params = message.params ?? {};
    const duration = Number(params.timeoutMs ?? 10000);
    if (!Number.isFinite(duration) || duration < 100 || duration > 300000) {
      this.send({
        id,
        ok: false,
        error: "timeoutMs must be between 100 and 300000.",
      });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        controller.abort(
          new Error(
            "ROS deadline exceeded; dispatched operations may still complete. No retry was made.",
          ),
        ),
      duration,
    );
    this.requests.set(id, controller);
    let abort;
    const interrupted = new Promise((_resolve, reject) => {
      abort = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", abort, { once: true });
    });
    try {
      const result = await Promise.race([
        this.execute(message.op, params, controller.signal),
        interrupted,
      ]);
      this.send({ id, ok: true, result });
    } catch (error) {
      this.send({ id, ok: false, error: String(error.message || error) });
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", abort);
      this.requests.delete(id);
    }
  }

  subscription(key, params, callback) {
    this.unsubscribe(key);
    if (this.subscriptions.size >= 64)
      throw new Error("Subscription limit reached.");
    const { QoS } = this.ros;
    const qos = new QoS(
      QoS.HistoryPolicy.RMW_QOS_POLICY_HISTORY_KEEP_LAST,
      1,
      params.reliable
        ? QoS.ReliabilityPolicy.RMW_QOS_POLICY_RELIABILITY_RELIABLE
        : QoS.ReliabilityPolicy.RMW_QOS_POLICY_RELIABILITY_BEST_EFFORT,
      params.transientLocal
        ? QoS.DurabilityPolicy.RMW_QOS_POLICY_DURABILITY_TRANSIENT_LOCAL
        : QoS.DurabilityPolicy.RMW_QOS_POLICY_DURABILITY_VOLATILE,
    );
    const state = { last: 0, pending: false, value: undefined };
    const subscription = this.node.createSubscription(
      text(params.type, "Message type"),
      text(params.topic, "Topic"),
      { qos },
      (message) => {
        try {
          const value = fieldValue(message, params.field);
          if (callback) callback(value);
          else {
            state.value = value;
            state.pending = true;
          }
        } catch (error) {
          this.event("subscriptionError", key, error.message);
        }
      },
    );
    this.subscriptions.set(key, { subscription, state });
  }

  unsubscribe(key) {
    const existing = this.subscriptions.get(key);
    if (existing) {
      this.node.destroySubscription(existing.subscription);
      this.subscriptions.delete(key);
    }
  }

  tick(now = Date.now()) {
    for (const [key, { state }] of this.subscriptions) {
      if (state.pending && now - state.last >= 250) {
        state.pending = false;
        state.last = now;
        this.event("sample", key, state.value);
      }
    }
  }

  async service(type, name, request, signal) {
    text(type, "Service type");
    text(name, "Service name");
    const key = `${type}:${name}`;
    let client = this.clients.get(key);
    if (!client) {
      if (this.clients.size >= 128)
        throw new Error("Service client limit reached.");
      client = this.node.createClient(type, name);
      this.clients.set(key, client);
    }
    await available(() => client.isServiceServerAvailable(), signal);
    const typed = messageFromJson(
      this.ros,
      this.ros.require(type).Request,
      request,
    );
    return client.sendRequestAsync(typed, { signal });
  }

  async parameter(params, signal) {
    const node = text(params.node, "Node").replace(/\/+$/, "");
    const name = text(params.name, "Parameter");
    const response = await this.service(
      "rcl_interfaces/srv/GetParameters",
      `${node}/get_parameters`,
      { names: [name] },
      signal,
    );
    const raw = response.values[0];
    if (!raw || raw.type === 0) throw new Error("Parameter is not declared.");
    return this.ros.Parameter.fromParameterMessage({ name, value: raw });
  }

  async goal(params, signal) {
    const key = text(params.key, "Goal key");
    const previous = this.goals.get(key);
    if (previous && !previous.done)
      throw new Error(
        "Goal already active or outcome unknown; cancel or inspect it.",
      );
    const type = text(params.type, "Action type");
    const name = text(params.name, "Action name");
    const goal = messageFromJson(
      this.ros,
      this.ros.require(type).Goal,
      params.goal ?? {},
    );
    const identity = `${type}:${name}`;
    let client = this.actionClients.get(identity);
    if (!client) {
      if (this.actionClients.size >= 64)
        throw new Error("Action client limit reached.");
      client = new this.ros.ActionClient(this.node, type, name);
      this.actionClients.set(identity, client);
    }
    const state = { done: false, status: "waiting", cancelRequested: false };
    this.goals.set(key, state);
    try {
      await available(() => client.isActionServerAvailable(), signal);
    } catch (error) {
      state.done = true;
      state.status = "unavailable";
      throw error;
    }
    state.status = "requesting";
    // Keep ownership even if the request times out before acceptance arrives.
    const accepted = client.sendGoal(goal, (feedback) => {
      if (Date.now() - (state.lastFeedback ?? 0) >= 250) {
        state.lastFeedback = Date.now();
        this.event("feedback", key, feedback);
      }
    });
    accepted
      .then((handle) => {
        state.handle = handle;
        state.done = !handle.isAccepted();
        state.status = state.done ? "rejected" : "accepted";
        if (!handle.isAccepted()) return;
        if (state.cancelRequested) {
          void handle
            .cancelGoal()
            .catch((error) => this.event("goalError", key, error.message));
        }
        void handle
          .getResult()
          .then((result) => {
            state.done = true;
            state.status = handle.status;
            state.result = result;
            this.event("result", key, { status: state.status, result });
          })
          .catch((error) => {
            state.status = "unknown";
            this.event("goalError", key, error.message);
          });
      })
      .catch((error) => {
        state.status = "unknown";
        this.event("goalError", key, error.message);
      });
    const handle = await accepted;
    return { accepted: handle.isAccepted() };
  }

  async execute(op, params, signal) {
    signal.throwIfAborted();
    switch (op) {
      case "ping":
        return {
          transport: "rclnodejs",
          pid: process.pid,
          node: process.version,
        };
      case "subscribe":
        this.subscription(text(params.key, "Subscription key"), params);
        return true;
      case "unsubscribe":
        this.unsubscribe(params.key);
        return true;
      case "wait":
        return new Promise((resolve, reject) => {
          const key = `wait:${crypto.randomUUID()}`;
          const cleanup = () => {
            signal.removeEventListener("abort", abort);
            this.unsubscribe(key);
          };
          const abort = () => {
            cleanup();
            reject(signal.reason);
          };
          signal.addEventListener("abort", abort, { once: true });
          try {
            this.subscription(key, params, (value) => {
              if (encode(value) === encode(params.equals)) {
                cleanup();
                resolve(value);
              }
            });
          } catch (error) {
            cleanup();
            reject(error);
          }
        });
      case "graph": {
        const nodes = this.node
          .getNodeNamesAndNamespaces()
          .map(
            ({ name, namespace }) => `${namespace.replace(/\/+$/, "")}/${name}`,
          )
          .sort();
        return {
          nodes,
          services: this.node.getServiceNamesAndTypes().map(({ name }) => name),
          topics: this.node.getTopicNamesAndTypes().map(({ name }) => name),
          missing: (params.expectedNodes ?? []).filter(
            (name) => !nodes.includes(name),
          ),
        };
      }
      case "service":
        return this.service(
          params.type,
          params.name,
          params.request ?? {},
          signal,
        );
      case "parameter.get":
        return (await this.parameter(params, signal)).value;
      case "parameter.set": {
        const current = await this.parameter(params, signal);
        let value = params.value;
        if (current.type === 2) value = integer64(value);
        if (current.type === 7) value = value.map((item) => integer64(item));
        const parameter = new this.ros.Parameter(
          params.name,
          current.type,
          value,
        );
        const response = await this.service(
          "rcl_interfaces/srv/SetParametersAtomically",
          `${params.node.replace(/\/+$/, "")}/set_parameters_atomically`,
          { parameters: [parameter.toParameterMessage()] },
          signal,
        );
        if (!response.result.successful)
          throw new Error(response.result.reason || "Parameter rejected.");
        return { accepted: true };
      }
      case "lifecycle.get":
        return this.service(
          "lifecycle_msgs/srv/GetState",
          `${text(params.node, "Node").replace(/\/+$/, "")}/get_state`,
          {},
          signal,
        );
      case "lifecycle.set": {
        const id = { configure: 1, cleanup: 2, activate: 3, deactivate: 4 }[
          params.transition
        ];
        if (!id) throw new Error("Unsupported lifecycle transition.");
        const response = await this.service(
          "lifecycle_msgs/srv/ChangeState",
          `${text(params.node, "Node").replace(/\/+$/, "")}/change_state`,
          { transition: { id } },
          signal,
        );
        if (!response.success)
          throw new Error("Lifecycle transition rejected.");
        return response;
      }
      case "goal":
        return this.goal(params, signal);
      case "goal.status": {
        const state = this.goals.get(params.key);
        return {
          known: !!state,
          done: state?.done ?? true,
          status: state?.status ?? "unknown",
        };
      }
      case "cancel": {
        const state = this.goals.get(params.key);
        if (!state)
          throw new Error("No owned goal; worker restart loses ownership.");
        if (state.done) return { requested: false, done: true };
        state.cancelRequested = true;
        if (!state.handle) return { requested: true, acknowledged: false };
        const response = await state.handle.cancelGoal();
        return {
          requested: true,
          acknowledged: response.goals_canceling.length > 0,
        };
      }
      case "result": {
        const state = this.goals.get(params.key);
        if (!state) throw new Error("No owned goal.");
        await available(() => state.done, signal);
        if (state.status !== 4)
          throw new Error(`Goal finished with status ${state.status}`);
        return state.result;
      }
      case "process.start":
        return this.processes.start(params);
      case "process.stop":
        return this.processes.stop(params.key, signal);
      case "process.status":
        return this.processes.status(params.key);
      default:
        throw new Error(`Unknown worker operation: ${op}`);
    }
  }

  async close() {
    this.closed = true;
    for (const controller of this.requests.values())
      controller.abort(new Error("Worker closed."));
    for (const key of this.subscriptions.keys()) this.unsubscribe(key);
    await this.processes.close();
  }
}

async function main() {
  const packagePath = process.argv[2];
  if (!packagePath)
    throw new Error("Select an rclnodejs package directory in settings.");
  const ros = createRequire(import.meta.url)(packagePath);
  await ros.init();
  const node = ros.createNode(
    `streamdeck_worker_${process.pid}`,
    process.argv[3] || "",
  );
  const send = (frame) => {
    if (process.stdout.destroyed) return;
    let line = encode({ v: 1, ...frame });
    if (Buffer.byteLength(line) > MAX_FRAME) {
      line = encode({
        v: 1,
        id: frame.id,
        key: frame.key,
        event: frame.event ? "subscriptionError" : undefined,
        ok: false,
        error: "ROS payload exceeds IPC size limit.",
        value: "Payload too large.",
      });
    }
    if (frame.event && process.stdout.writableLength > MAX_FRAME * 4) return;
    process.stdout.write(PREFIX + line + "\n");
  };
  const worker = new NativeWorker(ros, node, send);
  ros.spin(node);
  const ticker = setInterval(() => worker.tick(), 50);
  const heartbeat = setInterval(
    () => send({ event: "heartbeat", value: { pid: process.pid } }),
    1000,
  );
  send({ event: "heartbeat", value: { pid: process.pid } });
  const input = createInterface({ input: process.stdin });
  input.on("line", (line) => {
    if (Buffer.byteLength(line) > MAX_FRAME) return;
    try {
      void worker.handle(JSON.parse(line));
    } catch {
      send({ ok: false, error: "Malformed IPC request." });
    }
  });
  process.stdout.on("error", () => input.close());
  await new Promise((resolve) => input.once("close", resolve));
  clearInterval(ticker);
  clearInterval(heartbeat);
  await worker.close();
  node.destroy();
  ros.shutdown();
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
