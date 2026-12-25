import streamDeck, {
  action,
  SingletonAction,
  type DialDownEvent,
  type DialRotateEvent,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import {
  configuration,
  dialValue,
  displayValue,
  numeric,
  object,
  Telemetry,
  telemetryValue,
  workflow,
} from "./controls.js";
import type { Interlock } from "./interlock.js";
import type { Settings } from "./ros.js";
import { RosWorker, WorkerPool, type WorkerEvent } from "./worker.js";
import { connections } from "./connections.js";
import { pauseNav2 } from "./nav2-stop.js";

type Surface = WillAppearEvent<Settings>["action"];
type Session = {
  surface: Surface;
  settings: Settings;
  local: Settings;
  revision: number;
  config: Record<string, unknown>;
  worker: RosWorker;
  busy: boolean;
  cancelled: boolean;
  activeGoal: boolean;
  ownedProcess?: boolean;
  targetChanged?: boolean;
  draft?: number;
  rotation?: Promise<void>;
  ticks: number;
  token: string;
  timer?: NodeJS.Timeout;
  dispose?: () => void;
};
const pool = new WorkerPool();
const stoppingWorkers = new Map<RosWorker, number>();
const instances: RosAction[] = [];
let interlock: Interlock;

async function draw(
  surface: Surface,
  title: string,
  color = "#173c59",
): Promise<void> {
  if (surface.isDial()) {
    const [label, ...value] = title.split("\n");
    await surface.setFeedback({ title: label, value: value.join(" ") });
  } else if (surface.isKey()) {
    await Promise.all([
      surface.setTitle(title),
      surface.setImage(
        `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"><rect width="144" height="144" rx="12" fill="${color}"/></svg>`,
      ),
    ]);
  }
}

async function failure(surface: Surface, error: unknown): Promise<void> {
  streamDeck.logger.error(String(error));
  await draw(surface, "ERROR\nSee logs", "#702a2a");
  if (surface.isKey() || surface.isDial()) await surface.showAlert();
}

abstract class RosAction extends SingletonAction<Settings> {
  protected readonly sessions = new Map<string, Session>();

  constructor() {
    super();
    instances.push(this);
    connections.onChange(() => {
      for (const session of [...this.sessions.values()]) {
        session.cancelled = true;
        if (session.busy || session.activeGoal || session.ownedProcess) {
          session.targetChanged = true;
          void draw(session.surface, "OLD TARGET\nSTOP / CANCEL").catch(
            (error: unknown) => streamDeck.logger.error(String(error)),
          );
          continue;
        }
        void this.setup(session.surface, session.local)
          .then(async (next) => {
            if (this.current(next)) await this.ready(next);
          })
          .catch((error: unknown) => failure(session.surface, error));
      }
    });
  }

  protected async setup(
    surface: Surface,
    settings: Settings,
  ): Promise<Session> {
    this.release(surface.id);
    const { settings: resolved, revision } =
      await connections.snapshot(settings);
    if (revision !== connections.revision)
      throw new Error("Target changed during setup; reload settings.");
    const session: Session = {
      surface,
      settings: resolved,
      local: settings,
      revision,
      config: configuration(resolved.config),
      worker: pool.get(resolved),
      busy: false,
      cancelled: false,
      activeGoal: false,
      ticks: 0,
      token: crypto.randomUUID(),
    };
    this.sessions.set(surface.id, session);
    return session;
  }

  protected release(id: string): void {
    const previous = this.sessions.get(id);
    if (!previous) return;
    clearInterval(previous.timer);
    previous.dispose?.();
    previous.cancelled = true;
    this.sessions.delete(id);
  }

  override async onWillAppear(event: WillAppearEvent<Settings>): Promise<void> {
    try {
      const session = await this.setup(event.action, event.payload.settings);
      if (!this.current(session)) return;
      await this.ready(session);
    } catch (error) {
      await failure(event.action, error);
    }
  }

  override async onDidReceiveSettings(
    event: DidReceiveSettingsEvent<Settings>,
  ): Promise<void> {
    try {
      const session = await this.setup(event.action, event.payload.settings);
      if (!this.current(session)) return;
      await this.ready(session);
    } catch (error) {
      await failure(event.action, error);
    }
  }

  override onWillDisappear(event: WillDisappearEvent<Settings>): void {
    this.release(event.action.id);
  }

  protected async ready(_session: Session): Promise<void> {}

  protected current(session: Session): boolean {
    return this.sessions.get(session.surface.id) === session;
  }

  protected poll(session: Session, work: () => Promise<void>): void {
    let polling = false;
    const tick = async () => {
      if (polling || session.busy || !this.current(session)) return;
      polling = true;
      try {
        await work();
      } catch (error) {
        if (this.current(session)) await failure(session.surface, error);
      } finally {
        polling = false;
      }
    };
    session.timer = setInterval(() => {
      void tick();
    }, 1000);
    session.timer.unref();
    void tick();
  }

  protected async press(
    event: KeyDownEvent<Settings> | DialDownEvent<Settings>,
    work: (session: Session) => Promise<void>,
  ): Promise<void> {
    try {
      const session =
        this.sessions.get(event.action.id) ||
        (await this.setup(event.action, event.payload.settings));
      if (session.busy) return;
      if (
        session.targetChanged &&
        !session.activeGoal &&
        !session.ownedProcess
      ) {
        const next = await this.setup(event.action, session.local);
        await this.ready(next);
        throw new Error(
          "Target changed; check the new target and press again.",
        );
      }
      session.busy = true;
      try {
        await work(session);
      } finally {
        session.busy = false;
      }
    } catch (error) {
      await failure(event.action, error);
    }
  }

  protected assertTarget(session: Session): void {
    if (
      session.targetChanged ||
      session.revision !== connections.revision ||
      !this.current(session)
    ) {
      throw new Error("Target changed; no new operation was dispatched.");
    }
    interlock.assertAllowed();
  }

  ownedWorkers(): RosWorker[] {
    return [...this.sessions.values()]
      .filter(
        (session) => session.busy || session.activeGoal || session.ownedProcess,
      )
      .map((session) => session.worker);
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.monitor" })
class MonitorAction extends RosAction {
  protected override async ready(session: Session): Promise<void> {
    const model = new Telemetry();
    const key = session.token;
    const mode = session.settings.operation || "topic";
    const label =
      session.settings.label || (mode === "graph" ? "GRAPH" : "ROS");
    const staleMs = numeric(session.config.staleMs, 3000);
    if (staleMs < 250) throw new Error("staleMs must be at least 250.");
    const render = async () => {
      if (!this.current(session)) return;
      const state = model.state(session.worker.connected, staleMs);
      await draw(
        session.surface,
        `${label}\n${state === "live" ? telemetryValue(model.value, session.config) : state.toUpperCase()}`,
        state === "live"
          ? session.config.equals !== undefined &&
            session.config.equals !== model.value
            ? "#66501c"
            : "#174d3c"
          : "#484848",
      );
    };
    const listener = (event: WorkerEvent) => {
      if (event.key !== key) return;
      if (event.event === "sample") model.sample(event.value);
      if (event.event === "subscriptionError") model.invalidate();
      void render().catch((error: unknown) =>
        streamDeck.logger.error(String(error)),
      );
    };
    session.worker.on("event", listener);
    session.dispose = () => {
      session.worker.off("event", listener);
      if (mode === "topic")
        void session.worker.request("unsubscribe", { key }).catch(() => {});
    };
    if (mode === "topic") {
      await session.worker.request("subscribe", { ...session.config, key });
      if (!this.current(session)) {
        await session.worker.request("unsubscribe", { key });
        return;
      }
    }
    this.poll(session, async () => {
      if (mode !== "topic") {
        const op = {
          graph: "graph",
          parameter: "parameter.get",
          lifecycle: "lifecycle.get",
        }[mode];
        if (!op)
          throw new Error(
            "Monitor operation must be topic, graph, parameter, or lifecycle.",
          );
        const value = await session.worker.request(op, session.config);
        if (mode === "graph") {
          const graph = object(value);
          const missing = graph.missing as unknown[];
          model.sample(
            missing.length
              ? `MISSING ${missing.length}`
              : `${(graph.nodes as unknown[]).length} nodes`,
          );
        } else if (mode === "lifecycle") {
          model.sample(object(object(value).current_state).label);
        } else model.sample(value);
      }
      await render();
    });
    await render();
  }

  override async onKeyDown(event: KeyDownEvent<Settings>): Promise<void> {
    // A monitor press reconnects/resubscribes; it never replays mutations.
    try {
      const session = await this.setup(event.action, event.payload.settings);
      await this.ready(session);
    } catch (error) {
      await failure(event.action, error);
    }
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.control" })
class ControlAction extends RosAction {
  protected override async ready(session: Session): Promise<void> {
    if (session.settings.operation === "goal") {
      const state = object(
        await session.worker.request("goal.status", {
          key: session.surface.id,
        }),
      );
      session.activeGoal = state.known === true && state.done !== true;
      const listener = (event: WorkerEvent) => {
        if (event.key !== session.surface.id || !this.current(session)) return;
        if (event.event === "result" || event.event === "goalError")
          session.activeGoal = false;
        const title =
          event.event === "feedback"
            ? `FEEDBACK\n${displayValue(event.value)}`
            : event.event === "result"
              ? `RESULT\n${displayValue(object(event.value).status)}`
              : "GOAL ERROR";
        void draw(session.surface, title).catch((error: unknown) =>
          streamDeck.logger.error(String(error)),
        );
      };
      session.worker.on("event", listener);
      session.dispose = () => session.worker.off("event", listener);
    }
    await draw(
      session.surface,
      `${session.settings.label || "ROS CONTROL"}\n${session.activeGoal ? "GOAL ACTIVE" : "READY"}`,
    );
  }

  override async onKeyDown(event: KeyDownEvent<Settings>): Promise<void> {
    await this.press(event, async (session) => {
      const op = session.settings.operation || "service";
      const key = session.surface.id;
      if (op === "goal") {
        const status = object(
          await session.worker.request("goal.status", { key }),
        );
        session.activeGoal = status.known === true && status.done !== true;
      }
      if (op === "goal" && session.activeGoal) {
        const result = object(await session.worker.request("cancel", { key }));
        await draw(
          session.surface,
          `CANCEL\n${result.acknowledged ? "ACKNOWLEDGED" : "REQUESTED"}`,
          "#66501c",
        );
        return;
      }
      if (!["service", "goal", "parameter.set", "lifecycle.set"].includes(op)) {
        throw new Error(
          "Select service, goal, parameter.set, or lifecycle.set.",
        );
      }
      this.assertTarget(session);
      if (op === "goal") session.activeGoal = true;
      const completion = session.worker.request(
        op,
        { ...session.config, key },
        numeric(session.config.timeoutMs, 10000) + 2000,
      );
      const [, result] = await Promise.all([
        draw(session.surface, "PENDING"),
        completion,
      ]);
      streamDeck.logger.info(JSON.stringify(result));
      if (op === "goal") {
        const accepted = object(result).accepted === true;
        session.activeGoal = accepted;
        await draw(
          session.surface,
          accepted ? "GOAL\nACCEPTED" : "GOAL\nREJECTED",
        );
      } else {
        let accepted: unknown = true;
        if (session.config.successField) {
          accepted = result;
          for (const part of String(session.config.successField).split("."))
            accepted = object(accepted)[part];
          if (accepted !== (session.config.successValue ?? true))
            throw new Error(
              "Service response did not meet its configured success condition.",
            );
        }
        await draw(session.surface, "RESPONSE\nRECEIVED");
      }
    });
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.process" })
class ProcessAction extends RosAction {
  protected override async ready(session: Session): Promise<void> {
    this.poll(session, async () => {
      const value = object(
        await session.worker.request("process.status", {
          key: session.surface.id,
        }),
      );
      if (!this.current(session)) return;
      const free = numeric(value.freeBytes, Number.MAX_SAFE_INTEGER);
      session.ownedProcess = ["running", "stopping"].includes(
        String(value.state),
      );
      const low = free < numeric(session.config.minFreeBytes, 1_073_741_824);
      const state = String(value.state);
      await draw(
        session.surface,
        `${session.settings.label || (session.config.kind === "record" ? "BAG" : "APP")}\n${
          low
            ? "LOW DISK"
            : state === "running"
              ? `${value.elapsed}s RUNNING`
              : state === "exited"
                ? `EXIT ${value.exitCode}`
                : state.toUpperCase()
        }`,
        low || (state === "exited" && value.exitCode !== 0)
          ? "#702a2a"
          : "#173c59",
      );
    });
  }

  override async onKeyDown(event: KeyDownEvent<Settings>): Promise<void> {
    await this.press(event, async (session) => {
      const key = session.surface.id;
      const status = object(
        await session.worker.request("process.status", { key }),
      );
      const running = ["running", "stopping"].includes(String(status.state));
      if (!running) this.assertTarget(session);
      const completion = session.worker.request(
        running ? "process.stop" : "process.start",
        { ...session.config, key },
        20_000,
      );
      const [, result] = await Promise.all([
        draw(session.surface, running ? "STOPPING\nWAIT FOR EXIT" : "STARTING"),
        completion,
      ]);
      streamDeck.logger.info(JSON.stringify(result));
      session.ownedProcess =
        object(result).state === "running" ||
        object(result).state === "stopping";
      await draw(
        session.surface,
        running ? "EXIT\nREPORTED" : "PROCESS\nSTARTED",
      );
    });
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.workflow" })
class WorkflowAction extends RosAction {
  override async onKeyDown(event: KeyDownEvent<Settings>): Promise<void> {
    const running = this.sessions.get(event.action.id);
    if (running?.busy) {
      running.cancelled = true;
      await draw(event.action, "CANCEL\nSCHEDULING");
      return;
    }
    await this.press(event, async (session) => {
      session.cancelled = false;
      await workflow(
        session.worker,
        session.config,
        () => this.assertTarget(session),
        () => session.cancelled,
        (index, total) => {
          void draw(session.surface, `WORKFLOW\n${index}/${total}`);
        },
        session.surface.id,
      );
      await draw(
        session.surface,
        session.cancelled ? "SCHEDULING\nCANCELLED" : "WORKFLOW\nCOMPLETED",
      );
    });
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.parameter" })
class ParameterAction extends RosAction {
  protected override async ready(session: Session): Promise<void> {
    this.poll(session, async () => {
      if (session.draft !== undefined || session.rotation) return;
      const value = await session.worker.request(
        "parameter.get",
        session.config,
      );
      if (this.current(session))
        await draw(
          session.surface,
          `${session.settings.label || String(session.config.name || "PARAMETER")}\n${displayValue(value)}`,
        );
    });
  }

  override async onDialRotate(event: DialRotateEvent<Settings>): Promise<void> {
    try {
      const session = this.sessions.get(event.action.id);
      if (!session) throw new Error("Parameter control is not ready.");
      if (session.busy)
        throw new Error("Wait for the parameter request to finish.");
      session.ticks += event.payload.ticks;
      if (session.rotation) return;
      session.rotation = (async () => {
        while (session.ticks && this.current(session)) {
          const base =
            session.draft ??
            numeric(
              await session.worker.request("parameter.get", session.config),
              0,
            );
          const ticks = session.ticks;
          session.ticks = 0;
          session.draft = dialValue(base, ticks, session.config);
          if (this.current(session))
            await draw(
              event.action,
              `DRAFT (PUSH)\n${session.draft}`,
              "#66501c",
            );
        }
      })();
      try {
        await session.rotation;
      } finally {
        session.rotation = undefined;
      }
    } catch (error) {
      await failure(event.action, error);
    }
  }

  private async commit(
    event: KeyDownEvent<Settings> | DialDownEvent<Settings>,
  ): Promise<void> {
    await this.press(event, async (session) => {
      if (session.rotation) await session.rotation;
      this.assertTarget(session);
      if (session.draft === undefined && session.config.value === undefined) {
        throw new Error(
          "Rotate to stage a value, or configure a preset value.",
        );
      }
      await session.worker.request("parameter.set", {
        ...session.config,
        value: session.draft ?? session.config.value,
      });
      session.draft = undefined;
      const actual = await session.worker.request(
        "parameter.get",
        session.config,
      );
      await draw(event.action, `READBACK\n${displayValue(actual)}`);
    });
  }

  override onDialDown(event: DialDownEvent<Settings>): Promise<void> {
    return this.commit(event);
  }
  override onKeyDown(event: KeyDownEvent<Settings>): Promise<void> {
    return this.commit(event);
  }
}

export function registerRosActions(gate: Interlock): void {
  interlock = gate;
  connections.onChange(() => {
    pool.retireUnused(
      new Set([
        ...instances.flatMap((instance) => instance.ownedWorkers()),
        ...stoppingWorkers.keys(),
      ]),
    );
  });
  streamDeck.actions.registerAction(new MonitorAction());
  streamDeck.actions.registerAction(new ControlAction());
  streamDeck.actions.registerAction(new ProcessAction());
  streamDeck.actions.registerAction(new WorkflowAction());
  streamDeck.actions.registerAction(new ParameterAction());
  process.once("beforeExit", () => {
    void pool.close();
  });
}

export async function stopNav2(settings: Settings): Promise<void> {
  const worker = pool.get(settings);
  stoppingWorkers.set(worker, (stoppingWorkers.get(worker) || 0) + 1);
  try {
    await pauseNav2(worker, settings.nav2Service);
  } finally {
    const remaining = (stoppingWorkers.get(worker) || 1) - 1;
    if (remaining) stoppingWorkers.set(worker, remaining);
    else stoppingWorkers.delete(worker);
  }
}
