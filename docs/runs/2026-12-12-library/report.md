# Library (CON-129): build run report

**Dates:** 2026-12-11 to 2026-12-14 · **Released in:** v0.80.0 (`a2c019e5`) ·
**Spec:** [docs/specs/archive/2026-12-11-library.md](../../specs/archive/2026-12-11-library.md)

## Outcome

The Library shipped: sources grouped into collections, read-only access by MCP role, the
`browse_library`, `search_library` and `read_library` tools, forwarding from SSH-linked
machines, and Settings › Library.

## How it was built

A Claude session led. Codex sessions built in file-disjoint lanes, each in its own worktree,
against contracts the lead committed first. Lanes never committed. For each lane the lead
checked ownership, committed, ran the gate on the pinned commit, had an independent reviewer
read the diff, and merged by commit.

| Stage | Lanes | Result |
|---|---|---|
| v1 build | core, access, link, mcp, wiring, ui, vm | Merged to the integration branch at `38dc04b3` |
| UX redo | browser | Four review rounds, merged at `9845e502` |

## The UX was rebuilt once

The owner rejected the first Settings › Library screen. Two design rounds followed, kept in
[docs/design/rounds](../../design/rounds):

1. Round 1 drew flows from reference apps on a blank frame. The owner's response: the
   designs must match the Settings page as it is.
2. Round 2 drew three directions on a real Settings frame. The owner chose the Browser
   direction: collections on the left, the file tree agents see on the right, with access
   managed in MCP › Roles.

The approved screens are the design references in
[design/reference/library](../../../design/reference/library).

## Review findings that changed the code

- **Excludes were not anchored (high).** A row's exclude matched the same name anywhere in
  the source. Row excludes are now root-anchored and escape glob characters.
- The tree lost focus and collapsed state across saves.
- Excluding an item and undoing it gave no feedback when it failed.
- ARIA roles on the collection list were invalid.

## Verification

- `npm run verify` passed on the merged main.
- Remote full end-to-end on the release tree: the first run had two retry-passes
  (`guest-links-ui`, `net-remote-files`) and did not count. The second was clean, 327
  passed ([run 49339820846](https://github.com/nima-karami/conduit/actions/runs/49339820846)).
- The owner signed off five screens in three themes.

## Left open

- `guest-links-ui` fails about one run in five on its own. Card filed.
- Agent hints still say "Machines" where the app says "Links". Card filed.
- Two accessibility nits in the Library row menu: the hidden menu button takes focus on
  click, and the actions cell does not take the row's hover style.
- Sub-cards of CON-129 remain: routing Library calls to a reachable main machine, and giving
  a session opened on another machine its collections before it starts.
