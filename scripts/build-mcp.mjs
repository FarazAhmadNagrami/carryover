// Builds the carryover-mcp server and puts it where Tauri's `externalBin`
// expects it (src-tauri/binaries/carryover-mcp-<target-triple>[.exe]).
// The installer then places it next to Carryover.exe, where the app looks.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri");
const triple = /host: (\S+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))?.[1];
if (!triple) throw new Error("couldn't read the Rust target triple from `rustc -vV`");
const ext = process.platform === "win32" ? ".exe" : "";

const target = join(root, "binaries", `carryover-mcp-${triple}${ext}`);

// tauri-build checks that the sidecar exists, even while building the sidecar
// itself, so leave an empty placeholder until the real one is copied in.
mkdirSync(dirname(target), { recursive: true });
if (!existsSync(target)) writeFileSync(target, "");
execFileSync("cargo", ["build", "--release", "--bin", "carryover-mcp"], { cwd: root, stdio: "inherit" });
copyFileSync(join(root, "target", "release", `carryover-mcp${ext}`), target);
console.log(`carryover-mcp ready for ${triple}`);
