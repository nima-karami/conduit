# d1-browser: a Finder-like Library browser

Settings › Library is a browser: collections on the left like Finder's sidebar, and the selected collection's real tree on the right, with excluded and never-shared items greyed and their reason shown. You build a collection by adding or dropping folders and files, exclude from a row's menu, and see who reads it in one quiet line that links to MCP › Roles.

1. **Arriving:** each collection row shows file count and reader roles. Skills is open: two sources as tree roots, never-shared items greyed (`.env.local`, `node_modules/`, `dist/`, a binary). Info on the right: agent paths, sources, today's reads.
2. **Making one:** "Design refs" is named in place. `docs/design` and the single file `UX.md` sit as two roots. The `⋯` menu on `rounds/` offers "Exclude this folder (rounds/**)"; Info shows what agents would see. Starts with no readers.
3. **Giving access:** the quiet line links to MCP › Roles, which gains a Library column. The Worker drawer has a "Library · can read" checklist; ticking Design refs leaves Notes off, with an Undo toast. A back link returns to the Library.
4. **Checking:** "View as Worker" filters the same tree to the exact agent paths (241 files). Collections Worker can't read stay greyed with the reason. Problems on the right: Notes' `~/notes` is missing; fix with "Use this folder" (`~/Documents/notes`, same 1,180 files), Locate… or Remove source.

**Decisions for the owner:** Library access stays editable on built-in roles; their tool permissions stay locked. A linked computer's role is still set in Links, and Roles shows it under "Used by". "View as" lists roles, not sessions.
