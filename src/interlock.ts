import type { Command, Runner, Settings } from "./ros.js";

export class Interlock {
  private blocked = true;
  private pendingStops = 0;

  get latched(): boolean {
    return this.blocked;
  }

  assertAllowed(): void {
    if (this.blocked)
      throw new Error("Software stop latched. Reset explicitly.");
  }

  latch(): void {
    this.blocked = true;
  }

  execute(
    runner: Runner,
    settings: Settings,
    command: Command,
  ): ReturnType<Runner> {
    this.assertAllowed();
    return runner(settings, command);
  }

  async stopRequest(request: () => Promise<void>): Promise<void> {
    this.blocked = true;
    this.pendingStops++;
    try {
      await request();
    } finally {
      this.pendingStops--;
    }
  }

  reset(heldMs: number): void {
    if (!Number.isFinite(heldMs) || heldMs < 2_000 || this.pendingStops > 0) {
      throw new Error(
        "Hold Reset for 2 seconds; stop requests must finish first.",
      );
    }
    this.blocked = false;
  }
}
