import assert from "node:assert/strict";
import test from "node:test";
import { namespace, resolveSettings, sharedSettings } from "../src/profiles.js";

const shared = sharedSettings({
  profiles: [
    {
      id: "main",
      manifest: "D:\\ROS Space\\pixi.toml",
      domainId: "12",
      rclnodejsPath: "E:\\native",
    },
  ],
  robots: [
    { id: "one", mode: "namespace", namespace: "/robot_one/" },
    { id: "two", mode: "domain", domainId: "42" },
  ],
});

test("shared defaults resolve once-configured paths and namespace without leaking stale local fields", () => {
  const resolved = resolveSettings(
    {
      manifest: "S:\\obsolete\\pixi.toml",
      domainId: "99",
      config:
        '{"topic":"battery","note":"{robot} {namespace}","value":"quoted \\"text\\""}',
    },
    shared,
  );
  assert.equal(resolved.manifest, "D:\\ROS Space\\pixi.toml");
  assert.equal(resolved.domainId, "12");
  assert.equal(resolved.namespace, "/robot_one");
  assert.deepEqual(JSON.parse(resolved.config!), {
    topic: "battery",
    note: "one /robot_one",
    value: 'quoted "text"',
  });
});

test("domain robots override only the shared profile domain and clear namespace", () => {
  const resolved = resolveSettings({}, { ...shared, selectedRobot: "two" });
  assert.equal(resolved.domainId, "42");
  assert.equal(resolved.namespace, "");
  assert.equal(resolved.rclnodejsPath, "E:\\native");
});

test("buttons require a shared profile and never fall back to per-button paths", () => {
  assert.equal(
    resolveSettings({ manifest: "C:\\ignored\\pixi.toml" }, shared).manifest,
    shared.profiles[0].manifest,
  );
  assert.throws(
    () =>
      resolveSettings(
        { manifest: "C:\\ignored\\pixi.toml" },
        sharedSettings({}),
      ),
    /profile/,
  );
  assert.throws(
    () => resolveSettings({ profile: "missing" }, shared),
    /profile/,
  );
  assert.throws(() => resolveSettings({}, sharedSettings({})), /profile/);
});

test("invalid robot and profile selections are rejected before use", () => {
  assert.equal(namespace("/"), "");
  for (const value of ["../robot", "/bad-name", "/1robot"])
    assert.throws(() => namespace(value));
  for (const raw of [
    { robots: [{ id: "bad", mode: "domain", domainId: "233" }] },
    { robots: [{ id: "bad", mode: "namespace", namespace: "/bad name" }] },
    { profiles: [{ id: "same" }, { id: "same" }] },
    { profiles: [{ id: "main" }], defaultProfile: "missing" },
    {
      robots: [{ id: "robot", mode: "domain", domainId: "1" }],
      selectedRobot: "missing",
    },
  ])
    assert.throws(() => sharedSettings(raw));
});
