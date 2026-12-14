# d2-matrix (round 2): One access grid
Settings › Library is a plain, dense table of collections (name, sources, files, readers, state), edited in place row by row. Making a collection means adding a row.
Access is one grid in MCP › Roles, reached through a "Tool rules | Library access" switch. Collections are rows, roles are columns, one checkbox per cell. Clicking a role's column header shows exactly what that role reads.
1. Arriving: three rows (Skills 214, Notes 1,180, Home repo 96 with `drafts/**` excluded), each showing its sources and its readers as read-only role tags. Cards below cover who reads, what is never shared, and what path agents see.
2. Making one: "Design refs" is a new row edited in place: a folder source with `rounds/**` excluded (157 files hidden) and a single-file source. A live preview shows the 16 files agents will see. Until a box is ticked, no role can read it.
3. Giving access: "Set access ›" on the Library row opens MCP › Roles › Library access with that row marked. The "Runs as it" row shows that TimePlay Laptop runs as Worker. Tick Worker × Design refs, and Notes stays unticked. A toast confirms it, with Undo.
4. Checking: clicking the Worker header opens "What Worker reads". It shows the readable tree (230 files), what isn't readable and why, and Worker's last reads and refusals. Notes shows a "Source missing" tag, with an inline fix row (use ~/Documents/notes, choose a folder, or remove the source).
Decisions for the owner:
- Readers are only shown in the Library, never edited there. Every who-reads-what fact is set in the grid alone (one place per fact).
- The grid adds a "Runs as it" header row (which computers and sessions use each role) and a "Readable" footer (file totals per role).
- The missing-source fix also appears in the grid, so a role check doesn't leave a broken collection behind. It changes a Library fact from MCP.
