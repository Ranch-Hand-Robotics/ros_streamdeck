# Action configuration

All paths below are examples, not defaults. Configure your ROS connection once
in **Shared settings** in any key's property inspector. Stream Deck persists
these settings for the plugin, including across app restarts. New keys use the
default shared profile; an individual key can choose another profile.

## Shared connections and robot selection

Expand **Manage shared connections & robots** in any key's inspector.
In **Connection profiles (JSON array)**, enter your own paths:

```json
[
  {
    "id": "main",
    "label": "My ROS environment",
    "manifest": "C:\\ROS\\workspace\\pixi.toml",
    "environment": "my-ros",
    "rclnodejsPath": "C:\\src\\rclnodejs",
    "domainId": "10"
  }
]
```

Set **Default profile ID** to `main`, then **Save shared settings**. Optional
profile fields are `pixiExe`, `nodeExe`, and `rmw`. Blank environment uses the
workspace default; blank Pixi uses PATH; blank Node uses the plugin runtime.
Native actions need the built rclnodejs directory, not a `.node` file.

Every button automatically uses the default shared profile. To override that,
expand **Use a different shared profile**, choose a named profile, then
**Save button**. There are no per-button connection paths or legacy connection
mode. Previously saved local paths are ignored: configure a shared profile
before using those buttons. Action-specific configuration stays per button,
and unrelated action fields are hidden.

In **Robots (JSON array)**, configure targets:

```json
[
  {
    "id": "robot_a",
    "label": "Robot A",
    "mode": "namespace",
    "namespace": "/robot_a"
  },
  {
    "id": "robot_b",
    "label": "Robot B",
    "mode": "namespace",
    "namespace": "/robot_b"
  },
  {
    "id": "remote",
    "label": "Remote robot",
    "mode": "domain",
    "domainId": "42"
  }
]
```

Set **Selected robot ID**, or leave blank to initially select the first entry.
Add a **Select ROS Robot** key: each press cycles targets. Alternatively choose
a specific target in its **Robot** dropdown and save the button. All selector keys
display the current robot. The selection persists globally.

Namespace mode sets the native worker node namespace and keeps the profile's
domain. Use **relative native names**, such as `"topic": "battery"` or
`"name": "controller/enable"`, to follow the selected namespace. Absolute ROS
names starting with `/` intentionally remain absolute. Parameter/lifecycle
`node` fields can also be relative. Graph `expectedNodes` should be fully
qualified. Domain mode overrides the profile's domain and uses the root
namespace. Domain IDs are strings from `"0"` to `"232"`.

CLI arguments do not automatically rewrite ROS names. Use `{namespace}` and
`{robot}` placeholders inside JSON string values when explicit targeting is
needed, for example:

```json
["topic", "echo", "{namespace}/battery", "--once"]
```

The same placeholders work inside native configuration/workflow JSON. A root
namespace expands to an empty string. No shell interpolation is used.

Changing shared connections or selecting another robot **re-latches the plugin**
and refreshes idle native keys; it never sends robot commands. Hold Reset again
after verifying the target. All buttons follow the shared robot selection,
and the latch remains plugin-wide. A running workflow stops scheduling new
mutations. Pending requests can still complete.

Visible keys with owned active goals/processes retain their **old worker** so
cancel/stop still targets the original robot. New starts are blocked on those
keys; after the old operation finishes, press to refresh and check the new
target, then press again to operate. This is not automatic cancellation or a
physical stop. Operations whose owning key disappeared are not guaranteed to
retain ownership through target changes; supervise those separately.

Matching environment/domain/RMW/module/runtime/namespace settings share a
worker, up to eight simultaneous workers. Idle old workers are retired on shared
connection changes; active owned controls keep theirs. Profiles and robots
support up to 32 entries each. See [native setup](rclnodejs-windows.md).

Paste each example into **Configuration (JSON object)**, then select the stated
operation. Examples use fictitious robot/simulator endpoints: substitute the
real interface type and controller contract before use. Saving may connect
monitors and perform reads, but never sends a control mutation.

## Monitor topics and controller acknowledgements

Action: **ROS Monitor**, operation: `topic`, label: `BATTERY`.

```json
{
  "topic": "/robot/battery",
  "type": "sensor_msgs/msg/BatteryState",
  "field": "percentage",
  "scale": 100,
  "digits": 0,
  "unit": "%",
  "staleMs": 3000,
  "reliable": false,
  "transientLocal": false
}
```

The field is a dot-separated path; numeric array indices are supported.
`digits` is 0-6. Subscription QoS defaults to keep-last depth 1,
best-effort, volatile. Match the publisher's actual QoS; enable transient-local
only for data whose age/meaning makes that appropriate.

For a robot-side watchdog or stop acknowledgement **that actually exists**:

```json
{
  "topic": "/robot/controller_stop_report",
  "type": "std_msgs/msg/Bool",
  "field": "data",
  "trueText": "STOP REPORTED",
  "falseText": "NOT REPORTED",
  "equals": true,
  "staleMs": 1000
}
```

Displays distinguish waiting, live, stale, and offline. `staleMs` must be at least 250. `equals` makes a fresh mismatch amber; green means fresh matching data,
**not a safe robot**. A latched/replayed acknowledgement does not prove current
physical state. Press a monitor to resubscribe; this never repeats mutations.
Freshness is based on receipt time, not the message's header timestamp.

## Graph readiness, lifecycle state, and parameter monitoring

ROS Monitor, operation `graph`:

```json
{ "expectedNodes": ["/robot/controller", "/robot/state_publisher"] }
```

Shows missing-node count or discovered node count. DDS discovery is eventually
consistent; presence alone does not establish operational readiness.

Operation `lifecycle`:

```json
{ "node": "/robot/controller" }
```

Operation `parameter`:

```json
{ "node": "/robot/controller", "name": "gain", "digits": 2 }
```

These are polled approximately once per second and remain read-only while latched.

## Services and simulation controls

Action: **ROS Service / Action / Lifecycle**, operation: `service`.

```json
{
  "name": "/sim/reset",
  "type": "std_srvs/srv/Trigger",
  "request": {},
  "successField": "success",
  "successValue": true,
  "timeoutMs": 10000
}
```

Replace this example with your simulator's actual service. Pause, reset,
world operations, and other simulation controls use the same mechanism; there
is no universal Gazebo service name or interface.

`successField` is an optional dot path in the response; `successValue` defaults
to `true`. A mismatch is an error. Without this contract, the key reports only
`RESPONSE RECEIVED`, not application success. Responses/errors are logged.

Requests are schema-directed. ROS `int64`/`uint64` fields accept safe JSON
integers or exact decimal strings; use strings outside JavaScript's safe integer
range. Unknown fields and out-of-range 64-bit values are rejected. For example:

```json
{
  "name": "/demo/add",
  "type": "example_interfaces/srv/AddTwoInts",
  "request": { "a": "9007199254740993", "b": 1 }
}
```

There is deliberately no arbitrary shell-command execution.

## Action goals and cancellation

Same action, operation `goal`:

```json
{
  "name": "/demo/fibonacci",
  "type": "example_interfaces/action/Fibonacci",
  "goal": { "order": 10 },
  "timeoutMs": 10000
}
```

First press requests a goal; subsequent press requests cancellation of its owned
active goal, even while the software latch is set. Feedback and final status are
displayed. Accepted means accepted, not completed; cancellation acknowledgement
is not a physical stop. Success is ROS action status 4; cancellation is status 5.
Ownership is in-memory and is lost on worker restart. Goals are not automatically
cancelled on key disappearance, worker shutdown, or local latch activation.

## Parameter presets and Stream Deck+ dials

Action: **ROS Parameter Preset / Dial**. For a key preset:

```json
{ "node": "/robot/controller", "name": "gain", "value": 0.8 }
```

For a dial:

```json
{
  "node": "/robot/controller",
  "name": "gain",
  "min": 0,
  "max": 2,
  "step": 0.05
}
```

Rotate stages/clamps a local draft; it does not publish. Push checks the latch,
sets the parameter atomically, and reads back the remote value. `integer: true`
rounds drafts for integer parameters. Parameter type is read from the remote
node and preserved; an invalid type is rejected. A staged draft is not updated
by concurrent remote changes until committed or settings are reloaded.
Setting a parameter requires the node's parameter services.

For a simple write through the generic control action, use operation
`parameter.set` with the same node/name/value configuration.

## Lifecycle transitions

Generic control action, operation `lifecycle.set`:

```json
{ "node": "/robot/controller", "transition": "configure" }
```

Supported transitions: `configure`, `activate`, `deactivate`, `cleanup`.
The lifecycle service's reported rejection is an error. A separate monitor or
workflow read can confirm the resulting lifecycle state.

## Managed applications and launch files

Action: **Managed Application / Launch / Rosbag**:

```json
{ "kind": "app", "app": "rviz2", "args": ["-d", "C:\\robot\\view.rviz"] }
```

Application presets are `rviz2`, `rqt`, and `gazebo` (`gz sim`). The executable
must already be available in the selected activated environment.

```json
{
  "kind": "launch",
  "package": "my_robot_bringup",
  "file": "sim.launch.py",
  "args": ["use_sim_time:=true"]
}
```

First press starts; next press requests termination and waits for process exit.
Status shows elapsed seconds, exit code, and low-disk warnings for recordings.
On Windows application/launch termination targets the owned PID tree, without
force; an uncooperative application can time out. This is not a robot stop.
Logs default to `%LOCALAPPDATA%\ros-streamdeck\logs`; optional `logDirectory`
must be absolute. No more than 16 managed processes run per worker.
Applications/launches are not automatically killed by worker shutdown, and
ownership is not persisted across restarts.

## Rosbag recording

Same managed-process action:

```json
{
  "kind": "record",
  "output": "C:\\bags\\session-001",
  "topics": ["/robot/battery", "/robot/diagnostics"],
  "storageId": "sqlite3",
  "minFreeBytes": 1073741824
}
```

Output must be an absolute **new, nonexistent** directory; change it for each
recording. Select topics, or explicitly set `"allTopics": true`.
Free space is checked before starting and reported during recording; low disk
does not automatically stop recording. Stop via the key and wait for confirmed
exit before using the bag. The helper uses configured `rosbag2_py.Recorder`,
explicit spin/stop, and metadata finalization. It is also asked to finalize on
worker stdin closure. Power loss, forced termination, or a hung worker can still
prevent clean finalization. Python is used only for recording, not native ROS IPC.

## Guided workflows

Action: **ROS Guided Workflow**:

```json
{
  "steps": [
    {
      "op": "lifecycle.set",
      "params": { "node": "/demo/controller", "transition": "configure" }
    },
    {
      "op": "wait",
      "params": {
        "topic": "/demo/ready",
        "type": "std_msgs/msg/Bool",
        "field": "data",
        "equals": true,
        "timeoutMs": 15000
      }
    },
    {
      "op": "service",
      "params": {
        "name": "/demo/check",
        "type": "std_srvs/srv/Trigger",
        "request": {}
      },
      "requireField": "success",
      "equals": true
    }
  ]
}
```

Use 1-32 steps. Allowed operations: `service`, `goal`, `result`,
`parameter.set`, `parameter.get`, `lifecycle.set`, `lifecycle.get`,
`process.start`, `wait`, `graph`. A `goal` step waits for acceptance; add a
subsequent `{"op":"result"}` step to wait for its successful completion.
Goal keys are assigned internally. For `process.start`, supply a distinct `key`
in params to track the process.

Each step waits for its response and every mutation rechecks the local latch.
`requireField`/`equals` checks an explicit response condition before advancing.
A failure stops scheduling. Second press cancels future scheduling, not the
current request, dispatched goal, process, or robot motion. Cancellation does not
undo earlier steps. No automatic retries or rollback are attempted.

## Failure and software-stop semantics

Every plugin start is locally latched. Add **Reset Software Latch**, hold two
seconds, then release to permit mutations. Reset never sends robot enable/reset.
**Nav2 Software Stop** immediately latches, then requests the selected robot's
Nav2 lifecycle manager to pause via `nav2_msgs/srv/ManageLifecycleNodes`
(`command: 1`, `PAUSE`). The default relative service is
`lifecycle_manager_navigation/manage_nodes`; optionally override **Nav2 manager
service** on the stop key. Relative names follow namespace selection, absolute
names stay absolute, and domain selection uses the selected domain. The native
package must have generated `nav2_msgs` interfaces.

`LATCHED / NAV2 ACK` means the manager returned `success: true`, not that physical
motion ceased. Rejection, missing interfaces/service, and transport failures
remain latched. No velocity topic or cancel-all endpoint is invented. The pause
affects the manager's configured nodes, not unrelated controllers or other
velocity sources. Reset only clears the local latch and never resumes Nav2.
Any Nav2 resume must be a separate deliberate control action. Cold start/DDS
latency and already-dispatched operations still matter.

Timeouts mean **unknown outcome**, not cancellation. A request can still finish
after its deadline; inspect remote state before retrying. Worker disconnection
rejects outstanding requests and never replays mutations. Existing sessions do
not silently adopt a replacement worker; reload settings/press a monitor after
the worker exits. A heartbeat older than four seconds shows offline, but a hung
worker is not forcibly replaced: restarting the plugin may be necessary.

This is not a safety-rated emergency stop. Existing processes, other controllers,
and already-dispatched motion continue. Controller-reported state is not physical
safety verification. Use independent hardware emergency-stop circuitry and a
robot-side watchdog.
