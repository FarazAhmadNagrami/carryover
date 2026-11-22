//! `carryover-mcp`: Carryover's MCP server over stdio.
//!
//! Register it with an MCP client, for example:
//!   claude mcp add carryover -- <path>/carryover-mcp
//!   codex  mcp add carryover -- <path>/carryover-mcp
//! It reads the desktop app's database read-only and exposes approved memories.

fn main() {
    if let Err(e) = carryover_lib::mcp::serve_stdio() {
        eprintln!("carryover-mcp: {e}");
        std::process::exit(1);
    }
}
