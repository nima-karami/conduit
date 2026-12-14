# d3 · Folder first: collections are labels (round 2)

Mechanism: Settings › Library is one flat list of shared folders and files. You share a thing, then label it; typing a label that doesn't exist makes the collection (no create step). Labels filter the list; who reads each label is set in MCP › Roles.

1. Arriving: the flat list (name, real path, excludes, labels, readers, file count), label filters on top; on the right each collection's sources/files/readers and a "who reads what" table per role, linking to MCP › Roles.
2. Making one: `design` is shared with `rounds/**` excluded in its side panel (shared/left-out counts); typing "Design refs" made the collection (toast + Undo). `UX.md` is being labelled from the row's label popover. Inset: Files panel › Share in Library… opens the same label field.
3. Giving access: a label's "Readable by › Change…" opens MCP › Roles with a back link to the Library. Roles gains a Library column; the Worker drawer gains "Can read from the Library" checkboxes. Ticking Design refs applies to TimePlay Laptop at once (toast + Undo); Notes stays unticked.
4. Checking: "See as: Worker" swaps the list for the agent's own `collection/source/path` tree (excludes and unreadable collections shown muted), with a test search and a refused read of Notes. The missing `~/notes` is pinned on top; Locate folder… re-points it and agents keep `Notes/notes/…`.

Decisions for the owner: (a) a new collection starts readable by Lead only; a source with no labels is shared with nobody. (b) Library access is editable on built-in roles; their tool rules stay locked. (c) Readers are shown in the Library but edited only in Roles. (d) A missing source shows to every viewer, whatever role you "see as".
