import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { streamDeckMock } from "./helpers/streamdeck.js";

test("robot selector persists global target, synchronizes keys and re-latches without dispatching commands", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ros-selector-"));
  let deck = await streamDeckMock(root);
  try {
    deck.globals({
      profiles: [{ id: "main", manifest: "D:\\example\\pixi.toml" }],
      defaultProfile: "main",
      robots: [
        { id: "one", label: "Robot One", mode: "namespace", namespace: "/one" },
        { id: "two", label: "Robot Two", mode: "domain", domainId: "42" },
      ],
      selectedRobot: "one",
    });
    deck.add("selector", "robot", {});
    deck.add("other", "robot", {});
    deck.add("reset", "reset", {});
    await deck.title("selector", "ROBOT\nRobot One");
    deck.send("reset", "keyDown");
    await delay(2100);
    deck.send("reset", "keyUp");
    await deck.title("reset", "LOCAL\nUNBLOCKED");
    const mark = deck.messages.length;
    deck.send("selector", "keyDown");
    const saved = await deck.wait(
      (message) => message.event === "setGlobalSettings",
      mark,
    );
    assert.equal(saved.payload?.selectedRobot, "two");
    await deck.title("selector", "ROBOT\nRobot Two", mark);
    await deck.title("other", "ROBOT\nRobot Two", mark);
    await deck.title("reset", "HOLD 2s\nTO UNBLOCK", mark);
    assert.equal(
      deck.messages
        .slice(mark)
        .some((message) => message.payload?.title === "RUNNING"),
      false,
    );
    deck.add("direct", "robot", { robotId: "one" });
    deck.send("direct", "keyDown");
    await deck.title("selector", "ROBOT\nRobot One", mark);
    await deck.close();
    deck = await streamDeckMock(path.join(root, "restart"), saved.payload);
    deck.add("restored", "robot", {});
    await deck.title("restored", "ROBOT\nRobot Two");
  } finally {
    await deck.close();
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
});
