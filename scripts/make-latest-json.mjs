// Writes latest.json for the Tauri updater from a folder of release files.
// Usage: node scripts/make-latest-json.mjs <version> <folder> "<notes>"
// The folder holds the files that will be attached to the GitHub release:
//   Carryover-Windows-x64-setup.exe(.sig), Carryover-macOS-universal.app.tar.gz(.sig)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [version, dir, notes = ""] = process.argv.slice(2);
if (!version || !dir) throw new Error("usage: make-latest-json.mjs <version> <folder> [notes]");
const base = `https://github.com/carryoverapp/carryover/releases/download/v${version}`;
const sig = (f) => readFileSync(join(dir, `${f}.sig`), "utf8").trim();

const platforms = {};
const win = "Carryover-Windows-x64-setup.exe";
if (existsSync(join(dir, `${win}.sig`))) platforms["windows-x86_64"] = { signature: sig(win), url: `${base}/${win}` };
const mac = "Carryover-macOS-universal.app.tar.gz";
if (existsSync(join(dir, `${mac}.sig`))) {
  for (const arch of ["darwin-aarch64", "darwin-x86_64"]) platforms[arch] = { signature: sig(mac), url: `${base}/${mac}` };
}
if (!Object.keys(platforms).length) throw new Error("no signed update files found");

writeFileSync(join(dir, "latest.json"), JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2));
console.log(`latest.json for ${version}: ${Object.keys(platforms).join(", ")}`);
