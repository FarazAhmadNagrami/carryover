use std::path::Path;

fn main() {
    // tauri-build requires the carryover-mcp sidecar to exist, including while
    // the sidecar itself is being compiled and in CI checks. Leave an empty
    // placeholder; scripts/build-mcp.mjs replaces it with the real binary before
    // `tauri dev` and `tauri build`.
    let triple = std::env::var("TARGET").unwrap_or_default();
    let ext = if triple.contains("windows") {
        ".exe"
    } else {
        ""
    };
    let sidecar = format!("binaries/carryover-mcp-{triple}{ext}");
    if !Path::new(&sidecar).exists() {
        std::fs::create_dir_all("binaries").expect("create binaries/");
        std::fs::write(&sidecar, b"").expect("write sidecar placeholder");
    }
    tauri_build::build()
}
