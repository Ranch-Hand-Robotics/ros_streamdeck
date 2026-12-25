import type { Requester } from "./worker.js";

export async function pauseNav2(
  worker: Requester,
  service?: string,
): Promise<void> {
  const name = service || "lifecycle_manager_navigation/manage_nodes";
  if (!/^\/?[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z_][A-Za-z0-9_]*)*$/.test(name)) {
    throw new Error(
      "Nav2 manager service must be a valid relative or absolute ROS name.",
    );
  }
  // Nav2 ManageLifecycleNodes.PAUSE; never issue RESUME as part of local reset.
  const response = await worker.request(
    "service",
    {
      name,
      type: "nav2_msgs/srv/ManageLifecycleNodes",
      request: { command: 1 },
      timeoutMs: 10000,
    },
    12000,
  );
  if (
    !response ||
    typeof response !== "object" ||
    (response as Record<string, unknown>).success !== true
  ) {
    throw new Error("Nav2 lifecycle manager did not acknowledge pause.");
  }
}
