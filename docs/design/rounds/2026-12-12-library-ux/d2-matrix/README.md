# d2-matrix: One access grid
Settings › Library is a plain, dense table of collections, edited in place row by row like a spreadsheet; sources and excludes are sub-rows.
Access lives in one grid in Settings › MCP › Roles (collections × roles, one checkbox per cell); clicking a role column shows exactly what it reads.
1. Arriving: Library table with Skills, Notes and Home repo; their files, excludes, read-only "Read by" role tags, state, and the never-shared rules.
2. Making one: "Design refs" is a new row, with two source sub-rows (a folder and a single file) and `rounds/**` excluded, plus a live preview of what agents will see (16 files, 66 hidden).
3. Giving access: "Set access ›" opens MCP › Roles with the row in view. Ticking Worker × Design refs reaches TimePlay Laptop's sessions (the "Runs as it" row); Notes stays unticked; Undo toast.
4. Checking: clicking the Worker column opens "What Worker reads" on the right (effective tree, what's not readable and why, recent reads and refusals). Notes' missing source shows as a tag plus an inline fix row (use the found folder, choose another, or remove the source).
Decisions for the owner:
- The Library only shows who can read each collection; access is changed in the grid alone (one place per fact). Every role tag and "Set access" link goes to the grid.
- A new collection starts unreadable by every role until a box is ticked.
- The grid adds two header rows ("Runs as it", "Tool rules") so a linked computer's role is visible where access is set.
