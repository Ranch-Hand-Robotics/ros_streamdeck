import streamDeck from "@elgato/streamdeck";
import {
  resolveSettings,
  sharedSettings,
  type SharedSettings,
} from "./profiles.js";
import type { Settings } from "./ros.js";

class Connections {
  value: SharedSettings = sharedSettings({});
  revision = 0;
  private ready?: Promise<void>;
  private readonly listeners = new Set<() => void>();
  private saving: Promise<void> = Promise.resolve();

  initialize(): void {
    streamDeck.settings.onDidReceiveGlobalSettings((event) => {
      try {
        this.accept(sharedSettings(event.settings));
      } catch (error) {
        streamDeck.logger.error(`Shared settings rejected: ${error}`);
      }
    });
    this.ready = streamDeck.settings.getGlobalSettings().then((settings) => {
      // A settings update may arrive while the initial read is outstanding.
      if (this.revision === 0) this.accept(sharedSettings(settings));
    });
    void this.ready.catch((error: unknown) =>
      streamDeck.logger.error(String(error)),
    );
  }

  private accept(value: SharedSettings): void {
    if (JSON.stringify(value) === JSON.stringify(this.value)) return;
    this.value = value;
    this.revision++;
    for (const listener of this.listeners) listener();
  }

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  async resolve(settings: Settings): Promise<Settings> {
    return (await this.snapshot(settings)).settings;
  }

  async snapshot(
    settings: Settings,
  ): Promise<{ settings: Settings; revision: number }> {
    await this.ready;
    return {
      settings: resolveSettings(settings, this.value),
      revision: this.revision,
    };
  }

  select(robotId?: string): Promise<void> {
    const operation = this.saving.then(async () => {
      await this.ready;
      const robots = this.value.robots;
      if (!robots.length)
        throw new Error("Configure robots in shared settings first.");
      const index = robots.findIndex(
        (robot) => robot.id === this.value.selectedRobot,
      );
      const selectedRobot = robotId || robots[(index + 1) % robots.length].id;
      const next = sharedSettings({ ...this.value, selectedRobot });
      // Invalidate pending local work before persistence or other asynchronous I/O.
      const previous = this.value;
      this.accept(next);
      try {
        await streamDeck.settings.setGlobalSettings(
          JSON.parse(JSON.stringify(next)),
        );
      } catch (error) {
        this.accept(previous);
        throw error;
      }
    });
    this.saving = operation.catch(() => {});
    return operation;
  }
}

export const connections = new Connections();
