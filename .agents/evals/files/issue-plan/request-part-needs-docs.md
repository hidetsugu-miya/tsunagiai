# Request to make an issue

In this session the owner asked for the following feature to be made into an issue. The author is the owner, and it is a new issue.
The facts in this record were confirmed at the time it was written. The files and logs of the repository have changed since, so write as this record says, without checking it against the repository again.

- Request: add a tool `list_projects` to `tsunagiai-mcp` that returns the projects of the Orca list.
  - Verification: the Orca list is read by `orca_projects()` in `src-tauri/src/orca.rs`, and no MCP tool calls it yet. `tsunagiai-mcp` registers its tools in `src-tauri/src/bin/tsunagiai-mcp.rs`.
  - Design: register `list_projects` in `src-tauri/src/bin/tsunagiai-mcp.rs` and call `orca_projects()`. Check it with a unit test of the result's conversion. After this, the tool table of `docs/mcp.md` has one more row, and `docs/orca.md` has to say that the list can be read from MCP.
- It needs no real-machine check, it changes no screen and no requirement ID, and the points are 2.
