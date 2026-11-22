// Builds the carryover-mcp server and puts it where Tauri's `externalBin`
// expects it (src-tauri/binaries/carryover-mcp-<target-triple>[.exe]).
// The installer then places it next to the Carryover app, where the app looks.
//
// Usage: node scripts/build-mcp.mjs [target]
//   target defaults to the host. `universal-apple-darwin` builds both Mac
//   architectures and joins them with lipo, as `tauri build --target
//   universal-apple-darwin` needs.
import { execFileSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri");
const host = /host: (\S+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))?.[1];
if (!host) throw new Error("couldn't read the Rust target triple from `rustc -vV`");
const want = process.argv[2] ?? host;
const sidecar = (triple) => join(root, "binaries", `carryover-mcp-${triple}${triple.includes("windows") ? ".exe" : ""}`);

// build.rs leaves an empty placeholder for the sidecar so these builds can start.
function build(triple) {
  const args = ["build", "--release", "--bin", "carryover-mcp"];
  if (triple !== host) args.push("--target", triple);
  execFileSync("cargo", args, { cwd: root, stdio: "inherit" });
  const out = triple === host ? join(root, "target", "release") : join(root, "target", triple, "release");
  copyFileSync(join(out, `carryover-mcp${triple.includes("windows") ? ".exe" : ""}`), sidecar(triple));
}

if (want === "universal-apple-darwin") {
  const arches = ["aarch64-apple-darwin", "x86_64-apple-darwin"];
  arches.forEach(build);
  execFileSync("lipo", ["-create", "-output", sidecar(want), ...arches.map(sidecar)], { stdio: "inherit" });
} else {
  build(want);
}
console.log(`carryover-mcp ready for ${want}`);
