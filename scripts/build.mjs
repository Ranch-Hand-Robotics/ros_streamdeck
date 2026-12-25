import { build } from "esbuild";
import { cp, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";

const root = "com.ranchhandrobotics.ros.sdPlugin";
await mkdir(`${root}\\bin`, { recursive: true });
await mkdir(`${root}\\imgs`, { recursive: true });
await cp("worker", `${root}\\bin\\worker`, {
  recursive: true,
  filter: (source) => !source.includes("__pycache__"),
});
await build({
  entryPoints: ["src\\plugin.ts"],
  outfile: `${root}\\bin\\plugin.js`,
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
});

execFileSync(
  "powershell.exe",
  [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    "scripts\\icons.ps1",
    "-OutputDirectory",
    `${root}\\imgs`,
  ],
  { stdio: "inherit", windowsHide: true },
);
