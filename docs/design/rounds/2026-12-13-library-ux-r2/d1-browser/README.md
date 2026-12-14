# d1-browser · round 2: a Finder-like Library browser

**Mechanism.** Settings › Library is one two-pane browser: collections on the left like Finder's sidebar (count + who reads each), the selected collection's real tree on the right with the agent path beside every row; never-shared, excluded and binary items stay visible, greyed, with their reason.
You build by adding or dropping folders/files (each becomes a tree root) and exclude from a row's ⋯ menu; who can read is one quiet line linking to MCP › Roles, where the role drawer gains a Library checklist.

1. **Arriving:** Skills is open: two sources as roots, `.env.local`, `node_modules/`, `dist/` greyed as Never shared, a binary "Listed, never read". Notes and Home repo show their counts and readers in the list.
2. **Making one:** "Design refs" named in place, `docs/design` and the single file `UX.md` as two roots; the ⋯ popover on `rounds/` offers "Exclude this folder · rounds/**". Line reads "No role reads this yet · Choose who reads it in MCP › Roles ›".
3. **Giving access:** that link opens MCP › Roles (with "‹ Back to Library · Design refs"); the table gains a Library column, the Worker drawer a "Library collections it can read" checklist. Ticking Design refs (Notes stays off) gives an Undo toast naming TimePlay Laptop.
4. **Checking:** "View as: Worker" turns the same tree into exactly what Worker reads (2 collections, 286 files); unreadable collections collapse greyed. A problem strip says Notes' `~/notes` is missing, with Use this folder (`~/Documents/notes`), Locate…, Remove source.

**Decisions for the owner:** access is set only in the role drawer (Library never edits it, only links); Library checkboxes stay editable on built-in roles while their tool rules stay locked. "View as" lists roles, not sessions; a linked computer's role is still set in Links and shows under "Used by".
