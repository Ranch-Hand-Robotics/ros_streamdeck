import streamDeck, {
  action,
  SingletonAction,
  type KeyDownEvent,
  type KeyUpEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { performance } from "node:perf_hooks";
import { Interlock } from "./interlock.js";
import { appCommand, parseArgs, run, type Settings } from "./ros.js";
import { registerRosActions, stopNav2 } from "./ros-actions.js";
import { connections } from "./connections.js";

const interlock = new Interlock();
const busy = new Set<string>();
let stopStatus = "NO REQUEST";
connections.initialize();
connections.onChange(() => {
  interlock.latch();
  stopStatus = "TARGET CHANGED";
  void refreshLatchKeys().catch((error: unknown) =>
    streamDeck.logger.error(String(error)),
  );
});

async function refreshLatchKeys(): Promise<void> {
  const updates: Promise<void>[] = [];
  for (const key of streamDeck.actions) {
    if (!key.isKey()) continue;
    if (key.manifestId === "com.ranchhandrobotics.ros.stop") {
      updates.push(
        key.setTitle(
          interlock.latched ? `LATCHED\n${stopStatus}` : "SOFT STOP",
        ),
      );
    } else if (key.manifestId === "com.ranchhandrobotics.ros.reset") {
      updates.push(
        key.setTitle(
          interlock.latched ? "HOLD 2s\nTO UNBLOCK" : "LOCAL\nUNBLOCKED",
        ),
      );
    }
  }
  await Promise.all(updates);
}

async function report(
  event: KeyDownEvent<Settings> | KeyUpEvent<Settings>,
  work: () => Promise<void>,
): Promise<void> {
  try {
    await work();
  } catch (error) {
    streamDeck.logger.error(String(error));
    await event.action.setTitle("ERROR\nSee logs");
    await event.action.showAlert();
  }
}

async function execute(
  event: KeyDownEvent<Settings>,
  command: ReturnType<typeof appCommand>,
): Promise<void> {
  if (busy.has(event.action.id)) return;
  busy.add(event.action.id);
  try {
    // Check and start synchronously so a pending stop cannot be overtaken.
    const { settings, revision } = await connections.snapshot(
      event.payload.settings,
    );
    if (revision !== connections.revision)
      throw new Error(
        "Connection changed; press again after checking the target.",
      );
    const completion = interlock.execute(run, settings, {
      ...command,
      args: command.args.map((arg) =>
        arg
          .replaceAll("{namespace}", settings.namespace || "")
          .replaceAll("{robot}", settings.robot || ""),
      ),
    });
    const [, result] = await Promise.all([
      event.action.setTitle("RUNNING"),
      completion,
    ]);
    if (result.output) streamDeck.logger.info(result.output);
    await event.action.setTitle("EXITED 0");
    await event.action.showOk();
  } finally {
    busy.delete(event.action.id);
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.environment" })
class EnvironmentAction extends SingletonAction<Settings> {
  override async onKeyDown(event: KeyDownEvent<Settings>): Promise<void> {
    await report(event, async () => {
      await run(
        await connections.resolve(event.payload.settings),
        { executable: "ros2", args: ["--help"] },
        15_000,
      );
      await event.action.setTitle("ROS CLI\nREADY");
      await event.action.showOk();
    });
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.command" })
class CommandAction extends SingletonAction<Settings> {
  override async onKeyDown(event: KeyDownEvent<Settings>): Promise<void> {
    await report(event, () =>
      execute(event, {
        executable: "ros2",
        args: parseArgs(event.payload.settings.args || '["node","list"]'),
      }),
    );
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.app" })
class AppAction extends SingletonAction<Settings> {
  override async onKeyDown(event: KeyDownEvent<Settings>): Promise<void> {
    await report(event, () =>
      execute(event, appCommand(event.payload.settings)),
    );
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.stop" })
class StopAction extends SingletonAction<Settings> {
  override async onKeyDown(event: KeyDownEvent<Settings>): Promise<void> {
    const completion = interlock.stopRequest(async () => {
      const { settings, revision } = await connections.snapshot(
        event.payload.settings,
      );
      if (revision !== connections.revision)
        throw new Error(
          "Target changed while preparing stop; latched locally, request not sent.",
        );
      await stopNav2(settings);
    });
    stopStatus = "REQUESTING";
    try {
      await Promise.all([completion, refreshLatchKeys()]);
      stopStatus = "NAV2 ACK";
    } catch (error) {
      stopStatus = "FAILED";
      streamDeck.logger.error(String(error));
      await event.action.showAlert();
    } finally {
      await refreshLatchKeys();
    }
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.reset" })
class ResetAction extends SingletonAction<Settings> {
  private readonly presses = new Map<string, number>();

  override onKeyDown(event: KeyDownEvent<Settings>): void {
    this.presses.set(event.action.id, performance.now());
  }

  override async onKeyUp(event: KeyUpEvent<Settings>): Promise<void> {
    const start = this.presses.get(event.action.id);
    this.presses.delete(event.action.id);
    await report(event, async () => {
      interlock.reset(start === undefined ? 0 : performance.now() - start);
      stopStatus = "NO REQUEST";
      await refreshLatchKeys();
      await event.action.showOk();
    });
  }

  override onWillDisappear(event: WillDisappearEvent<Settings>): void {
    this.presses.delete(event.action.id);
  }
}

@action({ UUID: "com.ranchhandrobotics.ros.robot" })
class RobotAction extends SingletonAction<Settings> {
  constructor() {
    super();
    connections.onChange(() => {
      void this.refresh().catch((error: unknown) =>
        streamDeck.logger.error(String(error)),
      );
    });
  }

  private async refresh(): Promise<void> {
    const robot = connections.value.robots.find(
      (entry) => entry.id === connections.value.selectedRobot,
    );
    for (const key of streamDeck.actions) {
      if (key.manifestId === "com.ranchhandrobotics.ros.robot" && key.isKey()) {
        await key.setTitle(
          `ROBOT\n${robot?.label || robot?.id || "CONFIGURE"}`,
        );
      }
    }
  }

  override async onWillAppear(): Promise<void> {
    await this.refresh();
  }
  override async onKeyDown(event: KeyDownEvent<Settings>): Promise<void> {
    await report(event, async () => {
      await connections.select(event.payload.settings.robotId);
      await this.refresh();
    });
  }
}

streamDeck.actions.registerAction(new EnvironmentAction());
streamDeck.actions.registerAction(new CommandAction());
streamDeck.actions.registerAction(new AppAction());
streamDeck.actions.registerAction(new StopAction());
streamDeck.actions.registerAction(new ResetAction());
streamDeck.actions.registerAction(new RobotAction());
registerRosActions(interlock);
streamDeck.actions.onWillAppear(() => {
  void refreshLatchKeys().catch((error: unknown) =>
    streamDeck.logger.error(String(error)),
  );
});
streamDeck.connect();
