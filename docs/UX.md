# UX: Conduit

How Conduit works for the people and agents who use it. No colours, fonts or sizes: those are
in [UI.md](UI.md). Each load-bearing line carries `[evidence: pointer]`, `[owner, date]` or
`[assumption]`. Paths are relative to the repo root.

**Places, flows and rules here describe the network release** `[owner, 2026-12-22]` ([ADR 0008](adr/0008-one-conduit-network.md),
[Network core](specs/archive/2026-12-22-network-core.md)). It shipped in v0.83.0. Some evidence
pointers date from before it, so a file or line may have moved.

## 1. Product

- **What it is:** a desktop workspace for running many coding-agent CLIs side by side (Claude
  Code, Codex, OpenCode, Kiro, Cursor, or any CLI on PATH). Each agent runs in a real terminal,
  with its files, changes and messages beside it. The agents can message each other and you
  through Conduit's tools. `[evidence: README.md; packages/workspace/agents/launchers.ts; packages/workspace/conduit-mcp/tool-policy.ts]`
- **Its heart:** agent terminals that keep running reliably side by side, and seeing at a glance
  which agent needs you. If either breaks, Conduit is pointless. `[owner, 2026-11-14]`
- **Posture:**
  - Sovereign: the window is open all day and you work in it. `[owner, 2026-11-14]`
  - Background: agents keep running with every window closed, and the Windows tray shows their state.
    `[evidence: CHANGELOG 0.57.0 and 0.65.0; packages/workspace/tray/tray-view.ts]`
- **Platforms:** Desktop and the browser, with the same interface; the browser also works on a phone. `[owner, 2026-12-22]`
  - Linux first, then Windows and macOS. `[owner, 2026-11-14]`
  - Large monitors first. 1024 wide is the narrowest that shows every zone `[owner, 2026-11-14]`; every screen also works at 390 wide `[owner, 2026-12-22]`.

## 2. Users

| User type | Human or agent | Expertise | Accessibility | Context and state | Jobs, in their words |
|---|---|---|---|---|---|
| **The owner** | Human | Expert developer, runs 5–20 agents at once | None stated; English only `[owner, 2026-11-14]` | At a desk for hours, often across two screens. Steps away for unattended runs and comes back to catch up. Dictates most text with Wispr Flow; moves around with the mouse `[owner, 2026-11-14]` | "Keep all my agents moving." "Know the moment one needs me." "See and review what they changed." "Let them hand work to each other." `[owner, 2026-11-14]` |
| **Agents** | Agent | Reads tool schemas, not the screen | Needs stable names and machine-readable state | Running inside a Conduit terminal, often unattended | Message other agents and the human, open subagents, ask for a decision and get the answer `[evidence: packages/workspace/conduit-mcp/tool-policy.ts:6-42]` |
| **A few other developers** | Human | Developers | Unknown | Unknown | Secondary: Conduit is built for the owner; a few others use it `[owner, 2026-11-14]`. No onboarding is designed for them |

The owner is the user every screen is designed for, so first-run and empty states stay short; there's no tutorial `[owner, 2026-11-14]`. Agents are users of the tools, not the
screens. Every feature in §4 names which of them it serves.

## 3. Interfaces

| Interface | Who uses it | Implication |
|---|---|---|
| **Voice (dictation)** | The owner, most of the time `[owner, 2026-11-14]` | Wispr Flow pastes dictated text into the focused field, usually a terminal. Long pasted text must arrive whole and in order (timed messages use bracketed paste and refuse messages over 16,000 characters `[evidence: packages/workspace/messages/message-text.ts; CHANGELOG 0.64.0]`). Every place you answer in words (terminal, compose, the request text field) must take a large paste cleanly. **Future, not now:** talk to a request directly, e.g. an agent asks "A or B?" and you discuss it and say "A" out loud instead of reaching for the mouse; voice commands through Wispr Flow `[owner, 2026-11-14]` |
| **Pointer** | The owner, to move around `[owner, 2026-11-14]` | Every action has a visible pointer path: no keyboard-only or right-click-only actions for anything core. Frequent targets are large and near where the eye already is |
| **Keyboard** | The owner, secondary | Shortcuts exist and stay (VS Code-style, rebindable `[evidence: packages/client/shortcuts.ts:21-248]`), but no feature depends on them. The command palette is the keyboard way to reach anything |
| **Agent (tool calls)** | Agents | Tool names, arguments and refusal codes are stable. State is exposed as data (handles, states, request ids), never only as something on screen `[evidence: apps/engine/conduit-mcp/host.ts; packages/workspace/conduit-mcp/tool-policy.ts]` |

## 4. Feature register

Frequency · Importance · Trigger · Input · Arrives unasked · Cost of a miss · Users · Place. All
rows are `[assumption]`, drafted from the code and the owner interview, until the owner corrects
them.

| Feature | Frequency | Importance | Trigger | Input | Unasked | Cost of a miss | Users | Place |
|---|---|---|---|---|---|---|---|---|
| Agent terminal (watch, type, paste dictation) | constant | heart | working with an agent | voice, pointer, keyboard | no | lost work | owner | Centre, the session's first tab |
| Agent list with state (Needs you, Working, Done, Idle, Stopped) | constant | heart | "which one needs me?" | pointer | yes (state changes) | annoyance → lost work | owner | Left pane, Agents; Dashboard, Agents |
| Needs you count | constant | heart | glancing at the window | pointer | yes | lost work (an agent stalls) | owner | App bar, the bell |
| Request queue: agent questions, approvals, stuck prompts, failed auto-resumes | several times a session | heart | an agent is blocked on you | pointer, voice (text field) | yes | lost work or harm (a wrong approval) | owner, agents | List under the bell; pop-up or tab to answer `[owner, 2026-11-14; CON-10]` |
| Start an agent (new session) | several times a session | core | a new task or a subagent | pointer | no | annoyance | owner, agents (open_session) | Left pane +, Dashboard's add button, palette, empty centre |
| Switch between agents | constant | core | following work | pointer | no | annoyance | owner | Left pane row click or command palette. Select several rows to move, relaunch or close them together. `[evidence: CHANGELOG 0.78.0]` |
| Spaces (group agents by project) | daily | supporting | organising a project | pointer | no | annoyance | owner | Left pane, Spaces; Dashboard, Agents |
| Parent and subagents tree | several times a session | core | an agent opened subagents, or a person moved one | pointer | no | annoyance | owner, agents | Left pane and Dashboard, indented under the parent |
| Changes (git status per repo) | several times a session | core | "what did it change?" | pointer | no | lost work | owner | Right pane, Changes |
| Review (diff walkthrough) | daily | core | before merging an agent's work | pointer, keyboard | no | harm (bad code merged) | owner | Centre, a Review tab |
| Files and find in files | several times a session | supporting | looking something up | pointer | no | annoyance | owner | Right pane, Files. Drag selected items out to another app or into another Conduit window. `[evidence: CHANGELOG 0.79.0; packages/client/files/folder-section.tsx:468; apps/desktop/main/main.ts:1313]` |
| Editor (Monaco) | daily | supporting | a small fix by hand | keyboard | no | lost work (unsaved) | owner | Centre, doc tabs |
| Messages between agents | daily | supporting | following a hand-off | pointer | yes (unread) | annoyance | owner, agents | Right pane, Messages |
| Approval card (today's policy asks) | several times a session | core | an agent's tool call is set to Ask | pointer | yes | harm or lost work | owner | Floating stack and the bell's list |
| Auto-resume after a usage limit | daily | core | a limit hits while you're away | none (runs by itself) | yes (only when it can't help) | lost work (hours idle) | owner | Agent bar and the bell's list |
| Timed messages | weekly | supporting | "nudge it later" | pointer | no | annoyance | owner | Agent bar, Schedule dialog |
| Snooze an agent | weekly | nice to have | an agent nags while you're busy | pointer | no | nothing | owner | Session menu |
| Agent tool policy (what agents may do) | set and forget | core | setting up, or after a surprise | pointer | no | harm | owner | Settings › MCP; Permissions in the agent bar or session menu |
| Machines in your network | as needed | core | working on another machine | pointer, agents | yes (offline, new sign-in) | lost work | owner, agents | Dashboard, Machines |
| People, roles and sharing | as needed | supporting | working with someone | pointer | yes (access requests) | harm (too much access) | owner | Dashboard, People; Share on a session or space |
| Library | weekly | core | keeping shared instructions right | pointer, agents | yes (proposed changes) | harm (a bad instruction approved) | owner, agents | Dashboard, Library |
| Folder browser `[owner, 2026-12-22]` | several times a session | core | choosing where an agent starts, on any machine | pointer, keyboard | no | annoyance | owner | In the New agent dialog. Behaviour: [Network core §2.9](specs/archive/2026-12-22-network-core.md) |
| Background service and tray | constant (unseen) | heart | always | none | yes (only on trouble) | lost work | owner | Tray, server banner |
| Server banner (service down, restarting) | rare | core | something broke | pointer | yes | lost work | owner | Under the app bar |
| OS notifications | daily | supporting | the window isn't focused | none | yes | annoyance | owner | OS |
| Command palette and search | daily | supporting | reaching anything fast | keyboard | no | nothing | owner | Overlay from the app bar |
| Settings, themes, fonts, density | set and forget | supporting | setting up | pointer | no | nothing | owner | Settings page |
| Update and What's new | rare | supporting | a release lands | pointer | yes | nothing | owner | App bar, floating stack, Settings › About |
| Plans (interactive `.conduit/plans`) | weekly | supporting | reviewing an agent's plan | pointer | no | annoyance | owner, agents | Centre, a doc tab |
| Multiple windows | weekly | supporting | two screens | pointer | no | nothing | owner | Palette, session menu |
| Answer requests and run commands by voice (future) | — | — | an agent asks; you answer out loud | voice | no | — | owner | Not now `[owner, 2026-11-14]` |

## 5. Places

**Network release** `[owner, 2026-12-22]`. A control goes in the smallest zone that covers everything it affects. Dashboard and Editor
are two full-window views that share only the app bar. There are two visual levels, one background and one surface, and icons
stand in for words wherever the icon is clear, with a tooltip and an accessible name.

**In both views**

| Place | Its job | What lives here | How you get here |
|---|---|---|---|
| **App bar** | The whole app and you | Logo; Dashboard/Editor switch at the top left (not shown while signed out); Back; Forward; where you are ("shop / Checkout refactor"; click to search everything, tooltip with the commands shortcut); app update with progress, only while there is one; Needs you; your picture; window buttons in Desktop only. Never Files, Changes, Messages, or anything else that changes with the picked agent: where you are is the one exception | Always visible |
| **Needs you** | Everything that waits for you | A bell with a count, and a list under it with who asks, why and the waiting time; Open and History | Click the bell; Mod+Shift+Y opens the soonest request |
| **Picture menu** | You | Settings, Sign out; signed out: Settings, Sign in `[owner, 2026-12-26]` | Click your picture |
| **Settings** | Configure Conduit | Full-screen page with its own side navigation: Account, Network, then General, Agents and launchers, Usage limits, MCP, Appearance, Shortcuts, About, with a machine picker when you have more than one. MCP has Settings, Roles, Agents, Grants and Activity. Links is gone; Library links to Dashboard, where its readers are set too `[evidence: packages/client/settings/settings-page.tsx:273-281; CHANGELOG 0.75.0]` | Picture menu; Back returns to where you were |
| **Server banner** | Say the background service is in trouble, and how to fix it | Retry, Stop all agents and continue, Restart agents to update `[evidence: packages/client/shell/server-banner.tsx:16-66]` | Appears by itself |
| **Floating stack** | Things that arrive unasked and need a decision or an acknowledgement | Approval card, toasts, update card `[evidence: packages/client/components/toasts.tsx:54-120]` | Appears by itself |
| **Request pop-up / request tab** | Answer one request with room to read it | Header · Context · Answer · Footer; pop-up for light requests, tab beside the agent's terminal, in Editor, for heavy ones `[owner, 2026-11-14; CON-10 iter-7]` | Click a request in Needs you |
| **Dialogs** | One focused task | New agent (with the folder browser inside it), Share, Invite, Confirm, Schedule `[evidence: packages/client/components/modal-layer.tsx]` | From a menu, button or palette |

**Editor: one agent.** Everything right of the left pane belongs to the picked agent and changes with it. With nothing picked,
only the left pane and the empty centre show.

| Place | Its job | What lives here | How you get here |
|---|---|---|---|
| **Left pane** | Choose a space and an agent; see every agent's state | Spaces; Agents with their count, status groups and subagents; search; New agent. No Settings, machines, people or Library. Signed out, Sign in at its foot `[evidence: packages/client/sessions/sidebar.tsx]` | Mod+B hides it |
| **Centre** | Work with the agent | Tabs: its terminal first, then files, diffs, reviews, web pages, history; splits. The open tab flows into the bar below it. In the centre, the agent's name is only on its tab. `[evidence: packages/client/shell/center-pane.tsx]` | Click an agent |
| **Agent bar** | What you can do to the agent | Permissions, timed messages, session menu on its own button. Only when it applies: the picture of someone else in control, with Take control. Release is in the session menu. On a file tab: the file's path and file actions | Under the tabs |
| **Right pane** | What the agent changed and said | Files, Changes, Messages, with counts. An icon rail at its right edge; rail and panel are one full-height card | Pick a rail icon; pick it again to close the panel. The rail stays |
| **Bottom bar** | Where the agent runs | Machine and connection, branch, worktree. No buttons, counts or app facts. Under the centre only | Visible while an agent is picked |

**Dashboard: everything.** No agent is open, so it has no agent bar, bottom bar or right pane.

| Place | Its job | What lives here |
|---|---|---|
| **Navigation** | Choose a section; there is no second way | Agents, Machines, People, Library (with the count of waiting changes) |
| **Header** | Act on the section | Name, its tabs (People, Roles, Activity; Files, Changes, History, Machines, Friction), search, sort, filter, add and more. For a space also its people, Share and a menu |
| **Agents** | See who is working | One table: sort by a column, group by space, parent, machine, person, state or program, choose the columns. A space shows its agents beside its Library and people |
| **Machines** | See where agents run, and which machine has room | One table with load, memory, programs, agents and owner; rename a machine or give it an icon in its row. The agents on a machine are on its own page |
| **People** | See who shares what | People, Roles and Activity are tables. Change a role in the person's row; open a person beside the table to see both directions of sharing |
| **Library** | Keep shared instructions right | Browse, read, and who can use it, side by side |

On a phone, the tables are lists, Dashboard's sections are tabs at the bottom, and an agent's Terminal, Files, Changes and Messages are tabs at its top,
with Back.

**What moved from v0.79.0**

| Control | From | To |
|---|---|---|
| Needs you list; "N need you" and its waiting time | Right pane; status bar | The bell and its list |
| Files, Changes, Messages toggles | Top bar | Right pane rail |
| Away | Status bar | Removed |
| Agent count; update progress; commands hint | Status bar | Left pane heading; app bar; search tooltip |
| Machine, branch, worktree | Status bar | Bottom bar |
| Settings | Left pane | Picture menu, with Account as its first section |
| Session menu | On the session's name | Its own button in the agent bar |

**Outside the window**

| Place | Its job | What lives here | How you get here |
|---|---|---|---|
| **Command palette** | Reach anything by typing | Sessions, agents, files; `>` for commands `[evidence: packages/client/navigation/command-palette.tsx]` | Where you are, in the app bar; Mod+P, Mod+Shift+P |
| **Tray** | State while no window is open | N agents running, M need you, Open Conduit, Stop all agents… `[evidence: packages/workspace/tray/tray-strings.ts]` | Windows notification area |

## 6. Flows

### Start an agent
- **Trigger:** a new task, or an agent needs a subagent.
- **Steps:**
  1. Click + in the left pane's Agents heading, or add in Dashboard → the New agent dialog opens with the last launcher and folders.
  2. Pick the machine (when there are several; **Freest machine** picks the least busy one that has the program), agent CLI, folders and an optional role brief → Launch. Folders on another machine are picked in the folder browser.
  3. The agent appears in the left pane under Working, and its terminal takes the centre.
- **Agents do it too:** `open_session`, which needs approval when the effective policy is Ask `[evidence: packages/workspace/conduit-mcp/tool-policy.ts:140-179]`.
- **Done when:** the CLI's prompt is ready in its terminal.
- **Failures → what you see → recovery:** the launch fails → a "Retry launch / Discard" card in the centre → retry, or pick another launcher `[evidence: packages/client/shell/center-pane.tsx:509-521]`.

### Notice and answer what needs you
- **Trigger:** an agent asks a question, wants an approval, is stuck at its CLI's prompt, or auto-resume can't help.
- **Steps:**
  1. The bell's count goes up. The agent moves to Needs you in the left pane if it's blocked, and a one-line notice appears if you're elsewhere. Nothing takes focus.
  2. Click the bell, in either view → one card per request: type icon, who's asking, a one-line ask, and why now.
  3. Click a card → a pop-up (light requests) or a tab beside that agent's terminal (heavy ones).
  4. Pick an option or say it in your own words (dictation works here) → Send → the next request loads.
- **Done when:** the agent has the answer, even if it had stopped waiting `[evidence: docs/specs/archive/2026-11-14-user-input-requests.md §4.3]`.
- **Failures:**
  - Answered elsewhere or withdrawn while open → the controls grey out and your text stays copyable.
  - An approval expired → "Allow next time" creates the rule without running the stale action.

### Catch up after being away
- **Trigger:** back after an unattended run.
- **Steps:**
  1. Look at the bell's count and the left pane's groups, or Dashboard sorted by needs you → Needs you first, then Done (not seen yet).
  2. Work through Needs you with Next →.
  3. Open each Done agent's Changes, then Review.
- **Done when:** nothing needs you and every Done agent has been seen.
- **Failures:** an agent hit a usage limit → auto-resume retried, or it shows in Needs you with the reason `[evidence: CHANGELOG 0.64.0]`.

### Review what an agent changed
- **Trigger:** an agent says it's done.
- **Steps:**
  1. Changes shows its repos, staged and unstaged.
  2. Review opens as a tab: mark files reviewed, add notes, stage or discard per hunk. For images, zoom and pan both versions together, flip between them in A/B, or drag the Swipe divider. `[evidence: CHANGELOG 0.79.0; packages/client/images/image-diff.tsx]`
- **Done when:** every file is marked reviewed, or the changes are staged.
- **Failures:** "Couldn't read git status" → Retry `[evidence: packages/client/source-control/changes-view.tsx:324-329]`.

### Agents hand work to each other
- **Trigger:** an agent splits work across subagents.
- **Steps:**
  1. The parent opens subagents (`open_session`) → they nest under it in the left pane, on any machine.
  2. They report back with `send_message` → the threads are visible in Messages. Agents can read the Conduit guide with `read_guide` `[evidence: apps/engine/conduit-mcp/host.ts:3430; CHANGELOG 0.75.0]`.
- **Done when:** the parent has its subagents' reports.
- **Failures:** a thread pauses after N agent messages → "Allow 20 more" `[evidence: packages/client/messages/conduit-mcp-strings.ts:142]`.

### Work across machines
- **Trigger:** you want an agent on another computer, or to work with someone. `[owner, 2026-12-22]`
- **Steps:**
  1. Sign in from the left pane or the picture menu; this computer joins. Add others in Dashboard › Machines with one command.
  2. Open any agent from Dashboard or the left pane: its terminal, files and changes come from its machine.
  3. Invite someone in Dashboard › People, and share a session, space or machine with them.
- **Done when:** you can type in the agent, wherever it runs.
- **Failures:** the machine is offline → the bottom bar says since when, the last screen stays and typing is off; it returns by itself. Someone else has control → the agent bar says who, with Take control. No access → the owner's name and Ask for access.

### The background service is in trouble
- **Trigger:** the service stops or restarts.
- **Steps:**
  1. A banner says what happened and offers Retry, or Stop all agents and continue.
  2. Terminals show "Reconnecting — input paused".
- **Done when:** the banner clears by itself.
- **Failures:** it stops after repeated crashes → the tray says when it will retry `[evidence: packages/workspace/tray/tray-view.ts:38-62]`.

## 7. States

| Place | Empty | Loading | Error | Too much | Stale or offline | No permission |
|---|---|---|---|---|---|---|
| Left pane | "No agents yet" + Start an agent | "Loading agents…" | — | Subagents fold; Stopped starts folded | Stale sessions: Relaunch / Close all stale | — |
| Centre | "Point an agent at a directory" + routes | — | Retry launch; process exited; missing home | Tab overflow | "Reconnecting — input paused" | Workspace Trust prompt |
| Changes | "The working tree is clean" | "Updating… · last read X ago" | "Couldn't read git status" + Retry | Per-repo lists | — | — |
| Messages | First-run line; "No messages in this scope" | — | "Messages couldn't be loaded" + Retry | Thread pause + Allow 20 more | — | "Messaging is turned off" + Open Settings |
| Needs you | "Nothing needs you" | — | "Can't reach the Conduit server…" + Retry | Cards; filters; a waiting agent is never filtered out | Requests show when their machine is offline | — |
| Dashboard | "Add your first machine"; "No agents running" | Skeleton rows; rows as machines answer | Reason + Retry | Search, filter, sort | Dimmed list; "Offline since …" | Locked machine: Ask for access |
| Folder browser | "No folders here" | Skeleton rows | No permission, gone, timed out: each its own message, last list kept | Search below this folder | Last list dimmed; returns by itself | Refused folders disabled, with the reason |
| Tray | "No agents running" `[assumption]` | Service starting | "stopped after repeated crashes" | — | Service unavailable | — |

Badge counts are not capped today `[evidence: packages/client/messages/conduit-mcp-view-model.ts:67-70]`.

## 8. Words

| Concept | Name in the UI | Never call it |
|---|---|---|
| A group of agents for one project | **Space** (All, No space) | project `[evidence: CHANGELOG "Projects are called Spaces"]` |
| One running program in a Conduit terminal: an agent CLI, a shell, anything | **Session**; when the program is an agent CLI you may say "agent" about what runs in it `[owner, 2026-11-14: leaning to session]` | agent (as the name of the thing in the list), terminal, process; today both "agent" and "session" are used `[evidence: packages/client/sessions/sidebar-strings.ts:62-130]` |
| A session that another session directs | **Subagent**; the other is its **parent**, at first the opener | helper, child; lead and worker, which are permission roles |
| The machine with the most room for another agent | **Freest machine** | best, recommended |
| Something that needs the human | **Request**; the list is **Needs you** | notification, decision, approval (for the whole list) `[owner, 2026-11-14]` |
| The three request types | **Approve · Answer · Review** `[owner, 2026-11-14; CON-10 iter-7]` | Permission, Choose, Question, Confirm, Attend, in the UI |
| The two docks either side of the centre | **Left pane** and **right pane**: the docks keep their place, so the names stay true `[owner, 2026-11-14]` | side panel, explorer, sidebar |
| The bars | **App bar** (top, whole app), **agent bar** (under the tabs), **bottom bar** (where the agent runs) `[owner, 2026-12-22]` | top bar, session bar, status bar |
| A computer in your network | **Machine** `[owner, 2026-12-22]` | node, server, link, host |
| What a person may do in a network | **Role**; what limits an agent's tools is an **agent role** `[owner, 2026-12-22]` | — |
| What a pane holds | A **panel**, named by its content: Spaces, Sessions, Files, Changes, Messages. Panels can move between panes `[owner, 2026-11-14]` | the pane's name for its content |
| The service that keeps agents running | **Background service** | server, daemon |
| Agent-to-agent communication | **Messages** | MCP, Conduit MCP (in user-facing copy) `[assumption: proposed]` |

**Copy rules:**
- Conduit's own words lead. Agent text is shown quoted, never styled as Conduit's, so an agent can't make its request look like a system permission `[evidence: docs/specs/archive/2026-11-14-user-input-requests.md §4.1]`.
- Short labels, key word first, no welcome text.
- Name things by what you recognise ("needs you", "changes"), not by how they're built.
- OS notifications carry Conduit's words only, never agent text.
- Errors say what happened and the fix, with a button for the fix.

## 9. Rules for this product

- **Nothing steals focus.** Anything that arrives unasked shows a count, a mark or a one-line notice. A pop-up opens only from your click or key. You may be mid-dictation in a terminal (Interrupt in proportion; Raskin: modes).
- **One place per fact.** The Needs you count lives on the bell in the app bar; other places link to it and don't repeat it. Machine, branch and worktree live in the bottom bar, and in Editor's centre the agent's name lives on its tab `[owner, 2026-12-22]` (One place per fact).
- **Every core action has a pointer path**, and every answer field takes long dictated text whole (Signifiers; the owner's interfaces).
- **The heart is always in view:** in Editor, the agent list and the active terminal never get covered by anything you didn't open yourself. Dashboard and Settings replace the view only when you choose them `[owner, 2026-12-22]` (Posture: sovereign).
- **Never move frequent controls.** The app bar is identical in both views, and its items, the left pane's order, the terminal tab's position, the rail and the bottom bar stay put. The network release moves controls once, as §5 lists `[owner, 2026-12-22]` (Raskin: habituation).
- **A control sits in the smallest zone that covers everything it affects** `[owner, 2026-12-22]`.
- **Always show what's happening:** agent states, the background service's state, waiting countdowns (Nielsen: system status).
- **Undo over confirm**, except where an action can't be undone (stopping agents, approving a tool call) (Norman: design for error).
- **Quiet: never write what structure or an icon already says** `[owner, 2026-12-22]`: "Whatever is inferred or could be communicated by structure, by an icon, we shouldn't really explain."
  - No subtitle under a page title, no helper line under a field, no heading that repeats what is under it.
  - State is an icon with a tooltip and an accessible name. The word is not printed beside it.
  - Normal states are silent: nothing says "Online", "Connected", "You have control" or "Up to date" in words.
  - A button is a verb. An empty state is at most one short line and its action.
  - Sentences are for a consequence the person can't see and can't easily undo, one each: giving control, connecting a machine, removing, deleting.
  - Test: remove the words. If nobody would act differently, they stay out.
- **Dense is fine; noisy isn't.** The owner is an expert, but things must not get lost: fewer types, clear icons, details on demand (Hick's law; owner feedback on CON-10, 2026-11-14).
- **Agents get data, not pixels.** Every state an agent may need is in a tool result, with stable names.
- **Feel like the products the owner likes:** VS Code for layout and editing, iOS and Apple for calm and clarity, Notion for readable, unhurried documents `[owner, 2026-11-14]` (Conventions).

## 10. Decisions and open questions

| Date | Decision | By | Why |
|---|---|---|---|
| 2026-12-22 | One layout for the network release: app bar, Dashboard and Editor (§5). Replaces the top bar, status bar and Needs you panel | owner | Controls had no rule for where they belong; people, machines and Library need a home |
| 2026-12-22 | Quiet screens (§9). Settings opens from the picture menu, and Account is a section of it | owner | Too much text made the screens worse; one place for everything about you |
| 2026-12-22 | A folder browser for any machine, inside the New agent dialog | owner | The remote folder picker fails with no way back |
| 2026-12-13 | (Moves to Dashboard, 2026-12-22) Library (CON-129): Settings › Library is a Finder-like browser (collections list + the real tree agents see, exclude in the tree, View as a role); who reads what is set in MCP › Roles (Library column + drawer checklist), editable on built-in roles too | owner | UX round 2 (`docs/design/rounds/2026-12-13-library-ux-r2/verdict.md`); round 1 rejected for not matching today's Settings page |
| 2026-11-17 | Permissions (CON-18 wireframes, 5 iterations) approved as drawn, except: a session's permissions open in a **dialog**, not a side panel | owner | Setting one session's permissions is a focused, occasional task; a side panel was the wrong weight for it |
| 2026-11-17 | A hand-started agent is capped at Worker unless you choose otherwise; the owner may explicitly choose any profile | owner | A self-reported agent kind cannot be verified, but an explicit session choice remains available |
| 2026-11-17 | Edit a session’s permissions from the window that owns the session. A connected owner window can edit profiles, defaults, agent-kind assignments and linked-machine policies. | CON-25 | Session edits use the session’s current owner. The shared policy uses the current version and an explicit review for native launch changes. |
| 2026-11-14 | Requests: a one-line card list in Needs you; answer in a pop-up, or a tab beside the agent; three types; one four-section layout; free text always on | owner | The sidebar answer cards felt crammed; too many types (CON-10 iter-6 → iter-7) |
| 2026-11-14 | Filter requests by session, lead group, space, type and machine | owner | Scale: many agents across spaces and machines |
| 2026-11-14 | Main interfaces are voice (dictation) and pointer; keyboard is secondary | owner | How the owner works |
| 2026-11-14 | Space, never project | owner | One name per concept |
| 2026-11-14 | Session for anything that runs in a Conduit terminal, not only agents (leaning; see open question 1) | owner | A session can run a shell or anything else |
| 2026-11-14 | Left pane and right pane are the docks; panels inside them are named by content and can move | owner | Panels will move around; content names must survive that |
| 2026-11-14 | Built for the owner; a few other developers use it, with no onboarding for them | owner | Who it's for |
| 2026-11-14 | Don't follow the OS light/dark setting, for now | owner | Not wanted now |
| 2026-11-14 | Voice answers and commands are future work | owner | Not now |
| 2026-11-14 | UX.md and UI.md live in `docs/`; the wireframe kit in `docs/design/` | owner | Keep design docs with the rest of the docs (noted in ADR 0003) |
| earlier | Agents keep running with the window closed; a three-process split | owner | Long unattended runs `[evidence: docs/adr/0007-three-process-split-and-terminal-runtime.md]` |
| earlier | Agents run their own CLIs on the owner's subscriptions; no API-key chat UI | owner | Subscriptions can't power the SDK `[evidence: docs/specs/INDEX.md]` |

**Open questions, most blocking first:**
1. **Session: final?** You lean to "session". Alternatives considered: *terminal* (true but plain, and it hides that an agent is working), *run* (suggests something that ends), *tab* (a UI detail). Recommendation: **session**. It's what tmux and terminals call a running program you come back to, and it already matches the code. If agreed, the left pane's "Agents" heading becomes "Sessions", "New agent" becomes "New session", and "subagent" stays.
2. **The feature register (§4):** correct how often, how important and the cost of a miss.
