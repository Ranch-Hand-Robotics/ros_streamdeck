import { spawn, type SpawnOptions } from "node:child_process";
import path from "node:path";

export type Settings = {
  pixiExe?: string;
  manifest?: string;
  environment?: string;
  domainId?: string;
  rmw?: string;
  args?: string;
  app?: string;
  config?: string;
  label?: string;
  operation?: string;
  rclnodejsPath?: string;
  nodeExe?: string;
  profile?: string;
  namespace?: string;
  robot?: string;
  robotId?: string;
  nav2Service?: string;
};

export type Command = { executable: string; args: string[] };
export type Invocation = {
  executable: string;
  args: string[];
  options: SpawnOptions;
};

export function parseArgs(value: string | undefined): string[] {
  const parsed: unknown = JSON.parse(value || "[]");
  if (
    !Array.isArray(parsed) ||
    !parsed.every((item) => typeof item === "string" && !item.includes("\0"))
  ) {
    throw new Error("Arguments must be a JSON array of strings.");
  }
  return parsed;
}

export function appCommand(settings: Settings): Command {
  const apps: Record<string, Command> = {
    rviz2: { executable: "rviz2", args: [] },
    rqt: { executable: "rqt", args: [] },
    gazebo: { executable: "gz", args: ["sim"] },
  };
  const preset = apps[settings.app || "rviz2"];
  if (!preset) throw new Error("Unknown application preset.");
  return { ...preset, args: [...preset.args, ...parseArgs(settings.args)] };
}

export function invocation(
  settings: Settings,
  command: Command,
  env: NodeJS.ProcessEnv = process.env,
): Invocation {
  const manifest = settings.manifest;
  const pixiExe = settings.pixiExe || "pixi.exe";
  if (!manifest || !path.win32.isAbsolute(manifest)) {
    throw new Error("Select an absolute path to your Pixi workspace manifest.");
  }
  if (settings.pixiExe && !path.win32.isAbsolute(settings.pixiExe)) {
    throw new Error(
      "A Pixi executable override must be an absolute Windows path.",
    );
  }
  if (path.win32.extname(pixiExe).toLowerCase() !== ".exe") {
    throw new Error("Pixi must be an .exe, not a shell script.");
  }
  const childEnv = { ...env };
  if (settings.domainId) {
    if (!/^\d+$/.test(settings.domainId) || Number(settings.domainId) > 232) {
      throw new Error("ROS_DOMAIN_ID must be an integer between 0 and 232.");
    }
    childEnv.ROS_DOMAIN_ID = settings.domainId;
  }
  if (settings.rmw) childEnv.RMW_IMPLEMENTATION = settings.rmw;
  if (settings.namespace !== undefined)
    childEnv.ROS_NAMESPACE = settings.namespace || "/";
  return {
    executable: pixiExe,
    args: [
      "run",
      "--manifest-path",
      manifest,
      ...(settings.environment ? ["-e", settings.environment] : []),
      "--",
      command.executable,
      ...command.args,
    ],
    options: {
      shell: false,
      windowsHide: true,
      cwd: path.win32.dirname(manifest),
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    },
  };
}

export type RunResult = { output: string };
export type Runner = (
  settings: Settings,
  command: Command,
  timeoutMs?: number,
) => Promise<RunResult>;

export const run: Runner = (settings, command, timeoutMs = 0) =>
  new Promise((resolve, reject) => {
    const call = invocation(settings, command);
    const child = spawn(call.executable, call.args, call.options);
    let output = "";
    let timer: NodeJS.Timeout | undefined;
    const append = (data: Buffer) => {
      output = (output + data.toString()).slice(-16_384);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Could not launch Pixi (${pixiExeLabel(settings)}). Check PATH or the executable override and workspace directory: ${error.message}`,
        ),
      );
    });

    function pixiExeLabel(settings: Settings): string {
      return settings.pixiExe || "pixi.exe from PATH";
    }
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ output });
      else reject(new Error(`Process exited with ${code}: ${output}`));
    });
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        // A timeout is not cancellation: Pixi may have already started a child.
        reject(new Error("Timed out; the command may still be running."));
      }, timeoutMs);
    }
  });
