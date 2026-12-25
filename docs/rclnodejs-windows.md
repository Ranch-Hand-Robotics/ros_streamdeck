# rclnodejs on Windows

## Status

Native integration is verified on Windows x64 with RoboStack ROS Lyrical,
Pixi 0.76.1, Python 3.14.10, VS 2022 Build Tools 17.14.47, Node 24.24.0 and
26.15.1. The native checkout is based on upstream `develop` at `efe08f3`,
version 2.3.2, with the Python-discovery patch on
`fix/windows-pixi-python-discovery` in the user's
[fork](https://github.com/ranchhandrobotics/rclnodejs).
This describes the tested local branch, not a published npm release or a claim
that the branch has been pushed.

The original registry installation compiled the addon but failed message
generation with `spawn py ENOENT`. Its parser selected `py -3` even though Pixi's
Python was active. Setting node-gyp's Python did not fix that separate code path.
The patch selects `RCLNODEJS_PYTHON`, then `PYTHON`, active Conda/Pixi Python,
PATH candidates, and finally Windows `py -3`. Explicit invalid overrides fail
clearly. Selection verifies Python 3 without a shell.

Twelve discovery regression tests and 64 targeted native tests passed on both
Node versions during the native fix. The plugin's live integration now also
passes on both versions: separate fixture/worker processes, pub/sub and stale
display, graph discovery, int64 services, parameter writes/readback, lifecycle
transitions, action feedback/results/cancellation, finalized rosbag recordings
with messages, and bundled plugin keys/dials/workflows against a mock host.

## Build or reuse the patched package

The existing built checkout can be configured once as `rclnodejsPath` in a
shared connection profile. Select its root directory, containing
`package.json`, `dist`, generated interfaces and the native build, not a source
file or `.node` binary.

For another machine, obtain the patched source and follow its
[build guide](https://github.com/RobotWebTools/rclnodejs/blob/develop/docs/BUILDING.md).
The following illustrative commands run from that checkout, with your own paths:

```powershell
pixi run --manifest-path C:\ROS\workspace\pixi.toml -e my-ros -- npm.cmd ci --foreground-scripts
pixi run --manifest-path C:\ROS\workspace\pixi.toml -e my-ros -- npm.cmd run build:dist
```

Use the checkout's supported build Node version and installed Visual C++ build
tools. `ci` runs native installation and message generation; `build:dist` creates
the package entry point consumed by the worker. If the checkout has no npm
lockfile, use `npm.cmd install` instead of `ci`. Keep the selected package's
generated interfaces and addon consistent with the activated ROS installation.
Node 26-built N-API artifacts were successfully exercised under Node 24 locally;
that is not a guarantee for every platform/toolchain.

No native package is installed in this plugin's root dependency graph, no
checkout path is hardcoded, and no external Pixi manifest is changed. The plugin
archive does not contain ROS, Pixi, or rclnodejs: recipients must configure their
own compatible installations.

## Verify the selected environment

From the plugin repository:

```powershell
npm.cmd run doctor -- --manifest C:\ROS\workspace\pixi.toml --environment my-ros --rclnodejs C:\src\rclnodejs
```

`--pixi-exe` and `--node-exe` accept explicit absolute executable paths.
Without them Pixi resolves through PATH and the worker uses the current Node
runtime. Omit `--environment` for the workspace default.

The small standalone probe has no package dependency or install step. It loads
the exact built package you select:

```powershell
$env:RCLNODEJS_PACKAGE = 'C:\src\rclnodejs'
$env:ROS_DOMAIN_ID = '93'
$env:ROS_AUTOMATIC_DISCOVERY_RANGE = 'LOCALHOST'
pixi run --manifest-path C:\ROS\workspace\pixi.toml -e my-ros -- node tools\rclnodejs\probe.mjs
```

It publishes only a unique local String topic and shuts down afterward. For the
complete integration test, use the explicit environment variables in the
[README](../README.md#live-integration-tests).

## Deployment and limits

For the Nav2 software-stop key, the selected ROS environment must include
`nav2_msgs`; regenerate the native interfaces after adding it. The key requests
`ManageLifecycleNodes.PAUSE`, not arbitrary CLI stop arguments. The existing
isolated integration fixtures validate general native transport, not a real
Nav2 controller or physical stopping behavior.

The Stream Deck manifest targets Node 24. The worker starts through Pixi so ROS
DLLs and middleware configuration are inherited; rclnodejs is not loaded in the
unactivated host. IPC is versioned framed stdio with IDs, deadlines, bounded
frames/pending requests, and heartbeat reporting. There is no network control
listener. Mutations are never replayed after timeout or disconnection.

Actual device/host interaction and GUI application availability still need
manual verification. Gazebo was not installed in the selected development
environment. Tests do not establish remote robot connectivity or bounded stop
latency. Agree on a robot-specific stop/acknowledgement/watchdog/reset contract
before adding a native stop backend; retain independent physical emergency-stop
circuitry. See [failure semantics](controls.md#failure-and-software-stop-semantics).
