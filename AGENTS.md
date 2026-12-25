# ROS 2 Stream Deck

## Project

Build a Windows-only Elgato Stream Deck plugin for ROS 2. The user's
existing RoboStack/Pixi workspace is `S:\ros\lyrical`; the manifest is
`S:\ros\lyrical\pixi.toml` and the named environment is `lyrical` (not `default`).
These are local development facts, never application defaults. Resolve Pixi
through PATH unless the user supplies an executable override. Require users to
select their workspace manifest; omit `-e` when no environment name is selected.
Never infer installation paths from a username, drive, or standard install folder.
Do not modify that external workspace, its dependencies, or the user's Stream
Deck installation without explicit permission.

## Architecture

- TypeScript, Node.js 24 runtime, official `@elgato/streamdeck` SDK.
- `src/plugin.ts`: key handlers; `src/nav2-stop.ts`: Nav2 PAUSE request;
  `src/ros.ts`: structured Pixi process runner;
  `src/interlock.ts`: experimental local software-stop latch.
- `com.ranchhandrobotics.ros.sdPlugin`: manifest and property inspector.
  `scripts\build.mjs` generates its bundled entry point and icons.
- Activate every ROS child with `pixi.exe run --manifest-path
<selected-manifest> [-e <selected-environment>] -- <executable> <arguments>`.
  Activation cannot change the parent Stream Deck process or a separate terminal.
- Use executable/argument arrays and `shell: false`. Never concatenate user
  settings into PowerShell, CMD, or shell expressions. Preserve paths with spaces.
- Connection profiles and selected robot persist in plugin-global settings;
  action configuration stays per key. No legacy/local connection fallback;
  all buttons resolve a shared profile. Keep unrelated action fields hidden and
  shared setup collapsed. Propagate domain/RMW and namespace to workers.
- `src/profiles.ts` validates/resolves shared profiles and robot targets;
  `src/connections.ts` handles SDK persistence and target revisions. Target changes
  re-latch, never replay commands, and preserve visible owned cancel/stop controls.
- `src/worker.ts` supervises a Pixi-launched Node/rclnodejs process over framed
  stdio. The native addon never loads into Stream Deck itself. Select the built
  package through `rclnodejsPath`; never embed a checkout or install location.
- `worker/native-worker.mjs` handles telemetry, services, goals, parameters and
  lifecycle; `worker/processes.mjs` supervises applications and recordings.
  CLI actions remain available without a native module.
- Deadlines report unknown outcomes, not cancellation. Never replay mutations.
  Read `docs/controls.md` and `docs/rclnodejs-windows.md` before transport changes.

## Software stop constraints

This is NOT a safety-rated emergency stop. Never imply DDS delivery, a successful
process exit, a red key, or a zero-velocity publication confirms physical safety.
An independent hardware emergency stop and robot-side watchdog are required.

Latch before validation, I/O, or process startup. Startup is latched. Block new
command/application starts while latched; environment diagnostics may run.
Stop requests must bypass the normal command gate. Missing configuration and
transport failures must leave the latch set. Never toggle/reset on a second stop
press or after a restart. Reset is a separate deliberate hold and must never
publish a robot enable command or restart motion.

The stop key requests Nav2 ManageLifecycleNodes.PAUSE through the shared native
worker. Require a positive service acknowledgement without claiming physical
safety. Local reset never requests Nav2 RESUME. Do not invent a universal stop
topic/service or use process termination as a robot stop. Existing processes
are not cancelled by the local latch. For other backends agree on the controller contract, acknowledgement,
watchdog, QoS, reset ownership, and fault behavior. Use mocks or an isolated
simulation; never send motion, stop, reset, or enable messages to real hardware
as part of automated tests.

## Development

Use Node.js 24+ and npm. On this machine Node is installed in
`C:\Program Files\nodejs`, but it may not be on a terminal's inherited PATH.
Update PATH only for the current process if needed. Do not install global tools.

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd test
npm.cmd run lint
npm.cmd run build
npm.cmd run validate
npm.cmd run doctor -- --manifest <selected-manifest> --environment <selected-environment>
```

`doctor` is a read-only local environment probe, not a robot connectivity test.
Native tests are opt-in (`npm.cmd run test:ros`) and require explicit
`ROS_STREAMDECK_TEST_MANIFEST` and `ROS_STREAMDECK_TEST_RCLNODEJS`; optionally set
`ROS_STREAMDECK_TEST_ENVIRONMENT` and `ROS_STREAMDECK_TEST_PIXI`. They use unique
fixture endpoints on ROS domain 93; set discovery to LOCALHOST.
Use `npm.cmd run format` for formatting. Commit dependency lockfiles, not generated
bundles, images, node_modules, logs, local ROS environments, or plugin archives.
Keep changes focused and add regression tests for changed behavior.

Do not link/install/restart the plugin automatically on a shared workstation.
Do not change published plugin or action UUIDs. Retain the repository MIT license.
