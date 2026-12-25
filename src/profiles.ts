import type { Settings } from "./ros.js";

export const connectionFields = [
  "pixiExe",
  "manifest",
  "environment",
  "domainId",
  "rmw",
  "rclnodejsPath",
  "nodeExe",
] as const;
export type Profile = Pick<Settings, (typeof connectionFields)[number]> & {
  id: string;
  label?: string;
};
export type Robot = {
  id: string;
  label?: string;
  mode: "namespace" | "domain";
  namespace?: string;
  domainId?: string;
};
export type SharedSettings = {
  profiles: Profile[];
  defaultProfile: string;
  robots: Robot[];
  selectedRobot: string;
};

export function namespace(value = ""): string {
  if (!value || value === "/") return "";
  const normalized = "/" + value.replace(/^\/+|\/+$/g, "");
  if (
    !/^\/[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z_][A-Za-z0-9_]*)*$/.test(normalized)
  ) {
    throw new Error("Namespace must contain valid ROS name segments.");
  }
  return normalized;
}

export function sharedSettings(raw: unknown): SharedSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Shared settings must be an object.");
  const input = raw as Record<string, unknown>;
  const list = <T>(
    name: string,
    validate: (item: Record<string, unknown>) => T,
  ): T[] => {
    const items = input[name] ?? [];
    if (!Array.isArray(items) || items.length > 32)
      throw new Error(`${name} must be an array of at most 32 entries.`);
    const ids = new Set<string>();
    return items.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item))
        throw new Error(`Invalid ${name} entry.`);
      if (
        typeof item.id !== "string" ||
        !/^[A-Za-z0-9_-]+$/.test(item.id) ||
        ids.has(item.id)
      ) {
        throw new Error(
          `${name} entries need unique nonempty IDs (letters, digits, _ or -).`,
        );
      }
      ids.add(item.id);
      if (item.label !== undefined && typeof item.label !== "string")
        throw new Error("Label must be text.");
      return validate(item);
    });
  };
  const profiles = list<Profile>("profiles", (item) => {
    const profile: Profile = {
      id: String(item.id),
      label: item.label as string | undefined,
    };
    for (const field of connectionFields) {
      if (item[field] !== undefined && typeof item[field] !== "string")
        throw new Error(`${field} must be text.`);
      if (typeof item[field] === "string") profile[field] = item[field];
    }
    if (
      profile.domainId &&
      (!/^\d+$/.test(profile.domainId) || Number(profile.domainId) > 232)
    )
      throw new Error("Domain must be 0-232.");
    return profile;
  });
  const robots = list<Robot>("robots", (item) => {
    if (item.mode !== "namespace" && item.mode !== "domain")
      throw new Error("Robot mode must be namespace or domain.");
    const robot: Robot = {
      id: String(item.id),
      label: item.label as string | undefined,
      mode: item.mode,
    };
    if (item.mode === "namespace") {
      if (item.namespace !== undefined && typeof item.namespace !== "string")
        throw new Error("Namespace must be text.");
      robot.namespace = namespace(item.namespace as string | undefined);
    } else {
      if (
        typeof item.domainId !== "string" ||
        !/^\d+$/.test(item.domainId) ||
        Number(item.domainId) > 232
      )
        throw new Error("Robot domainId must be a string from 0 to 232.");
      robot.domainId = item.domainId;
    }
    return robot;
  });
  const selected = (field: string, values: { id: string }[]) => {
    const id = input[field] ?? values[0]?.id ?? "";
    if (
      typeof id !== "string" ||
      (id && !values.some((value) => value.id === id))
    )
      throw new Error(`Unknown ${field}.`);
    return id;
  };
  return {
    profiles,
    robots,
    defaultProfile: selected("defaultProfile", profiles),
    selectedRobot: selected("selectedRobot", robots),
  };
}

export function resolveSettings(
  local: Settings,
  shared: SharedSettings,
): Settings {
  const profile = shared.profiles.find(
    (entry) => entry.id === (local.profile || shared.defaultProfile),
  );
  if (!profile) throw new Error("Configure a shared connection profile.");
  const resolved: Settings = { ...local };
  for (const field of connectionFields) resolved[field] = profile[field];
  const robot = shared.robots.find(
    (entry) => entry.id === shared.selectedRobot,
  );
  resolved.namespace = robot?.mode === "namespace" ? robot.namespace : "";
  if (robot?.mode === "domain") resolved.domainId = robot.domainId;
  resolved.robot = robot?.id || "";
  for (const field of ["args", "config", "nav2Service"] as const) {
    if (resolved[field]) {
      if (field === "nav2Service") {
        resolved[field] = resolved[field]!.replaceAll(
          "{namespace}",
          resolved.namespace || "",
        ).replaceAll("{robot}", resolved.robot || "");
        continue;
      }
      // Replace tokens only inside JSON string values, never JSON syntax.
      const replace = (value: unknown): unknown => {
        if (typeof value === "string")
          return value
            .replaceAll("{namespace}", resolved.namespace || "")
            .replaceAll("{robot}", resolved.robot || "");
        if (Array.isArray(value)) return value.map(replace);
        if (value && typeof value === "object")
          return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, replace(item)]),
          );
        return value;
      };
      resolved[field] = JSON.stringify(replace(JSON.parse(resolved[field]!)));
    }
  }
  return resolved;
}
