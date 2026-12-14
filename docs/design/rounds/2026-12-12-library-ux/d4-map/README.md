# d4-map: the access map

**Mechanism.** One map, four columns joined by lines: Computers → Roles → Collections → Sources. Click any box to light up everything it reaches; draw a line from a role to a collection to give access (one-line confirm), hover a line and ✂ Cut to remove it (Undo).
The same map is in Settings › Library (collections and sources are wide, where you add and edit sources) and in MCP › Roles › Map (roles are wide, where lines are drawn).

1. **Arriving** — Settings › Library: the full map. Skills, Notes and Home repo show their file counts and sources, and the lines show who reads each one (Lead → all three, Worker → Skills, Reviewer → Home repo, Observer → nothing). Hovering a line shows ✂ Cut.
2. **Making one** — + New collection adds a draft box to the map, and its sources appear as you add them. The right panel holds the name, the sources (folder plus file), the exclude `rounds/**`, what agents will see, and "No role yet".
3. **Giving access** — "+ connect" on Design refs opens MCP › Roles › Map (with a ← back to Library). Dragging from Worker to Design refs shows "Worker can read Design refs · applies to TimePlay Laptop". The panel lists what Worker reads and doesn't read, and Notes stays Lead only.
4. **Checking what an agent sees** — Click TimePlay Laptop and its path lights up (Worker → Skills and Design refs → their sources). The panel shows the exact tree Worker can open (273 files) and what it can't read. The missing ~/notes shows ⚠ on its boxes, and a strip above the map offers the fix: Use ~/Documents/notes · Locate… · Remove.

**Decisions for the owner.** In the Library, lines from roles can be cut but not drawn. Drawing a line jumps to MCP › Roles, so roles stay owned there (2026-12-12). Guests appear in the map as a box with no lines, so "never" is visible. Wide maps (10+ collections) would need a column filter or "focus on selection", which isn't drawn here.
