import type { Requester } from "./worker.js";

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a JSON object.");
  }
  return value as Record<string, unknown>;
}

export function configuration(
  text: string | undefined,
): Record<string, unknown> {
  return object(JSON.parse(text || "{}"));
}

export function numeric(value: unknown, fallback: number): number {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(parsed)) throw new Error("Expected a finite number.");
  return parsed;
}

export function displayValue(value: unknown): string {
  const text =
    typeof value === "number"
      ? Number(value.toFixed(3)).toString()
      : typeof value === "string"
        ? value
        : JSON.stringify(value);
  return (text ?? "null").slice(0, 60);
}

export function telemetryValue(
  value: unknown,
  config: Record<string, unknown>,
): string {
  if (typeof value === "boolean") {
    return String((value ? config.trueText : config.falseText) ?? value);
  }
  if (typeof value === "number") {
    const digits = numeric(config.digits, 1);
    if (!Number.isInteger(digits) || digits < 0 || digits > 6)
      throw new Error("digits must be an integer from 0 to 6.");
    return (
      (value * numeric(config.scale, 1)).toFixed(digits) +
      String(config.unit || "")
    );
  }
  return displayValue(value);
}

export class Telemetry {
  value: unknown;
  private receivedAt: number | undefined;
  private failed = false;

  sample(value: unknown, now = Date.now()): void {
    this.value = value;
    this.receivedAt = now;
    this.failed = false;
  }

  invalidate(): void {
    this.failed = true;
  }

  state(
    connected: boolean,
    staleMs: number,
    now = Date.now(),
  ): "offline" | "waiting" | "stale" | "live" {
    if (!connected || this.failed) return "offline";
    if (this.receivedAt === undefined) return "waiting";
    return now - this.receivedAt > staleMs ? "stale" : "live";
  }
}

export function dialValue(
  value: number,
  ticks: number,
  config: Record<string, unknown>,
): number {
  const min = numeric(config.min, 0);
  const max = numeric(config.max, 100);
  const step = numeric(config.step, 1);
  if (min > max || step <= 0)
    throw new Error("Dial needs min <= max and step > 0.");
  const next = Math.min(max, Math.max(min, value + ticks * step));
  return config.integer === true
    ? Math.round(next)
    : Number(next.toPrecision(12));
}

const mutations = new Set([
  "service",
  "goal",
  "parameter.set",
  "lifecycle.set",
  "process.start",
]);
const operations = new Set([
  ...mutations,
  "wait",
  "result",
  "graph",
  "parameter.get",
  "lifecycle.get",
]);

export async function workflow(
  worker: Requester,
  config: Record<string, unknown>,
  assertAllowed: () => void,
  cancelled: () => boolean,
  progress: (index: number, total: number) => void,
  key: string,
): Promise<void> {
  if (
    !Array.isArray(config.steps) ||
    config.steps.length < 1 ||
    config.steps.length > 32
  ) {
    throw new Error("A workflow requires 1-32 explicit steps.");
  }
  let goalKey: string | undefined;
  for (const [index, raw] of config.steps.entries()) {
    if (cancelled())
      throw new Error(
        "Workflow scheduling cancelled; dispatched commands are not undone.",
      );
    const step = object(raw);
    const op = String(step.op);
    if (!operations.has(op))
      throw new Error(`Unsupported workflow operation: ${op}`);
    const params = { ...object(step.params || {}) };
    if (op === "goal") params.key = goalKey = `${key}:step:${index}`;
    if (op === "result") {
      if (!goalKey) throw new Error("A result step must follow a goal step.");
      params.key = goalKey;
    }
    if (mutations.has(op)) assertAllowed();
    progress(index + 1, config.steps.length);
    const result = await worker.request(
      op,
      params,
      numeric(params.timeoutMs, 10_000) + 2000,
    );
    if (op === "goal" && object(result).accepted !== true)
      throw new Error("Workflow goal rejected.");
    if (step.requireField !== undefined) {
      let actual = result;
      for (const part of String(step.requireField).split("."))
        actual = object(actual)[part];
      if (actual !== step.equals)
        throw new Error(`Workflow condition failed at step ${index + 1}.`);
    }
  }
}
