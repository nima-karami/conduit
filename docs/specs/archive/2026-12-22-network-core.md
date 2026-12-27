---
status: implemented
date: 2026-12-22
supersedes: 2026-12-20-conduit-network.md, 2026-11-14-conduit-network.md, 2026-12-16-linked-machines-as-one.md
---

# Feature Spec: Network core (sign in, machines, sessions, agents working together)

**Tier:** FULL   **Feature type:** UI, with engine and cloud work
**Architecture and terms:** [ADR 0008](../../adr/0008-one-conduit-network.md)
**Ships together with:** [People and access](2026-12-22-network-people-and-access.md) · [Library](2026-12-22-network-library.md).

**Request (owner, 2026-12-22):** "Essentially we're creating a network for harnesses … it needs to be one step: absolutely no
setup … Whether or not we're using the desktop app or the web app is almost irrelevant."

## 1. Problem frame

- **Job:** see and direct every agent I run, on any machine, from wherever I am.
- **Actors:** a person; their agents; the engine on each machine; Conduit Cloud.
- **Success outcomes:**
  1. A new person gets from the sign-in page to their own network with one provider sign-in, typing nothing else.
  2. A computer with Desktop joins by signing in. A machine without it joins with one command.
  3. The same sessions, files, changes and actions are available in the browser and in Desktop.
  4. Any agent can lead any other agent its person can reach, on any machine.
- **Non-goals:** billing; running agents in Conduit Cloud; self-hosting it; a public directory of people; sharing model logins.

### Owner decisions (2026-12-22)

| ID | Decision |
|---|---|
| N-D1 | Sign-in is one step: a link opens the browser, you sign in, it sends you back. GitHub or Google, then a passkey. |
| N-D2 | One hosted Conduit Cloud. Nobody sets up a server. |
| N-D3 | SSH links and user links are deleted, with no transition. |
| N-D4 | The engine installs and works without Desktop (Conduit Lite). |
| N-D5 | The web client does everything. Desktop is a convenient way to get the same app. |
| N-D6 | Files, terminal and changes load only when someone attaches. "Chat" means the terminal window. |
| N-D7 | The first screen is agents at work. All networks appear in one view, other people's items marked. |
| N-D8 | My agents move freely across my own machines. |
| N-D9 | Machines and agents form a graph with no hierarchy. The interface shows them as lists; there is no graph view. |
| N-D10 | An agent can message the agent it works for, but can't hand the same task back to it. |
| N-D11 | Everything ships in one release. |
| N-D12 | Dashboard and Editor are two full-window views with one switch, laid out as in §2.4: a control goes in the smallest zone that covers everything it affects. |

**Kept from linked-machines-as-one:** my same-named spaces are one space (LM-D1); the machine marker is an icon with a tooltip,
never text in the left pane (LM-D2); Settings has a machine picker (LM-D3); remote agents alert like local ones (LM-D4); I control
all settings of my own machines (LM-D5). The rest of its §2 and §4 stays, with the network in place of the link, except that
guests and links are gone and control is taken explicitly.

## 2. Behavior & states

### 2.1 Sign in on the web
1. The sign-in page offers only **Continue with GitHub**, **Continue with Google** and **Use a passkey**.
2. A first sign-in creates "{first name}'s network" (the provider username if there is no name) and opens Dashboard. Its one
   action, **Add your first machine**, offers **This computer: download Desktop** and **Another computer: one command**.
3. After a first sign-in, one dismissible line offers to add a passkey. Later sign-ins with it take one touch.
4. An invite or session link opened while signed out returns to its target after sign-in. Browsers stay signed in for 30 days.

### 2.2 Sign in from Desktop
1. **Sign in**, at the foot of the left pane and in the picture menu, opens the default browser. A signed-out browser shows 2.1 first.
2. The browser then returns to Desktop, which comes to the front signed in, with this computer already in the network. A browser
   that was already signed in first shows whose account it is, with **Continue as {name}** and **Use another account**. If the
   account has a passkey, this step asks for it.
3. If the browser can't hand back, its page shows **Open Conduit** and a short code to type in Desktop.
4. Signed out, Desktop does all local work. Nothing local needs an account.
5. **Sign out** in Desktop offers "Also remove this computer from your network", unticked by default. Unticked, it stays reachable.
6. If the machine already runs Conduit Lite, Desktop uses that engine and the machine becomes Full.

### 2.3 Add a machine without Desktop (Conduit Lite)
1. **Add machine** shows one command for the chosen system: Linux x64, Windows x64 or Apple-silicon Mac.
2. The command installs the engine for the user who ran it, without administrator rights, then prints a link and a code and waits.
   It takes over an engine already there, with its running sessions, and never starts a second. An unsupported system stops with
   "Conduit doesn't run on {system} yet" and changes nothing.
3. The link opens a **Connect** page on any device: the machine's name and system, when and roughly where this started, the code
   to match, "Only continue if you just started this on {machine}", and "Agents on {machine} will be able to run commands on your
   other machines." If the account has a passkey, Connect asks for it. A code works once, for 10 minutes.
4. After **Connect**, the terminal and page both confirm, and the machine appears in open clients without a refresh. The engine
   then starts at boot, with nobody logged in. If that needs permission, the installer prints the one command.
5. The machine's page lists each agent CLI as **Ready**, **Not signed in** or **Not installed**, with **Sign in** and **Install**.
   Both open a terminal there with the command filled in, run only when the person confirms.
6. `conduit status`, `conduit login` and `conduit logout` report, rejoin and leave. Local sessions keep running.

### 2.4 Dashboard and Editor
[UX §5](../../UX.md#5-places) is part of this spec: every place, its contents, and where each control moved. Only links are dropped.

1. **App bar**, the same in both views: view switch, Back, Forward, where you are, app update (only while there is one), Needs
   you, your picture; in Desktop also window buttons. Only where you are follows the picked agent.
2. **View switch:** Dashboard opens after sign-in; later the last view does. Opening a session goes to Editor. Each view keeps its
   place. Signed out, there is only Editor and no switch.
3. **Needs you** is a bell with a count. Its list (Open, History) opens under it, over either view. The
   **picture** opens a menu: Away, Settings, Sign out; signed out, Away, Settings, Sign in. **Settings** is a full-screen page with
   its own side navigation; **Account** and **Network** are its first sections. Back returns to the same place.
4. **Editor.** Beside the left pane, everything belongs to the picked agent and changes with it: tabs, agent bar, right pane
   (Files, Changes, Messages) and bottom bar. None of them shows when nothing is picked.
5. **Dashboard** has one navigation, on the left: **Agents**, **Machines**, **People**, **Library**. To its right are a header and
   the section. No agent is open, so there is no agent bar, bottom bar or right pane.
6. The header has the section's name, **Search** (this section), **Filter** (person, machine, harness, network, state, Library
   type; a dot when on), **Sort** (recent, needs you first, name; grouping by lead, machine, person, state or none) and one add
   button. A space's header adds its people, **Share** and a menu. Each space keeps its own sorting.
7. **Agents** lists every session under its space. A space shows its agents beside its people and, read-only, its Library items. A
   shared space appears once, with everyone's agents. Other people's sessions carry their picture.
8. A session sits under its parent, even across machines: the agent that opened it, or the one a person gave it to
   ([cross-machine subagents](../2026-12-26-cross-machine-subagents.md)). A Dashboard row shows name, harness icon,
   machine, a state icon, and a message icon with a count when it has any. Its place in the tree shows who leads whom.
9. **Quiet.** Every screen follows the quiet rule in [UX §9](../../UX.md#9-rules-for-this-product). In §8, quoted words are the tooltip
   and accessible name of an icon unless the reference image prints them. Printing words the image doesn't show is a defect.

### 2.5 Attach to a session
1. One click opens the session in Editor, laid out like a local one. Nothing is requested from the machine before that.
2. If nobody is in control of my session, attaching puts me in control at once. On someone else's, it never does. Watchers see who
   is in control.
3. One person types at a time. **Take control** moves it at once between one person's own devices. Between people it asks; the
   request lapses after 30 seconds with no answer. The machine's owner can always take it. **Release**, in the session menu, gives it up, and so does
   closing the client or being disconnected for 30 seconds.
4. The terminal's size follows the person in control (ADR 0007 ownership stays). Watchers see that size, scaled or scrolled.
5. Detaching never affects the agent. **Stop** asks first and names the session and machine.
6. **New agent** asks for a harness, a space, a folder (§2.9), an optional first message, and a machine when there is more than one.
7. An action not possible from this client stays visible, disabled, with the reason.
8. Previews of files load from their own origin per workspace, with no access to the client's sign-in, under ADR 0005. A remote
   session's `localhost` address opens through the relay, for people with Control access.

### 2.6 Agents working together
1. The Conduit tools accept any machine or session the agent's person can reach. Permission profiles apply as they do locally.
2. A request goes agent → its engine → relay → target engine → target agent. The target engine checks access, then starts the
   session or delivers the message.
3. Giving a task creates a **leads** connection for that task. It ends when the task is reported done, is cancelled, or either
   session closes. Agents can hold several at once, and two may lead each other on different tasks.
4. A task carries its chain of agents. Giving it to an agent already in the chain is refused with `would_loop`. Chains stop at 8
   agents. Messages up or down the chain are always allowed. An agent with active tasks says which it is passing on (§3).
5. A message or report for an offline machine waits sealed in Conduit Cloud, is delivered once when it returns, and shows as
   **Waiting for {machine}**. After 30 days it goes back to the sender as undelivered.
6. A report for an agent that has ended goes to its person, under Needs you.
7. If a worker's machine goes offline, its lead is told, and told again when it returns.

### 2.7 Machines and devices
1. **Machines** lists my machines, the ones shared with me and, locked, those that members brought to a network I'm in (hidden
   from Guests): each is a card with its name and the agents running there; a state shows only when it isn't normal.
   Its page adds system, version, Full or Lite, agent CLIs, who has access, **Rename**, **Update**, **Remove** and two settings: start with the machine, and
   **Remote access**. With that off, the machine does only local work.
2. **Settings › Account › Devices** lists signed-in browsers and computers with last use and **Sign out**. A new sign-in is announced on the
   person's other devices and by email.
3. Removing a machine or signing out a device ends its access at once, including open views. This is the lost-laptop answer: a
   removed machine receives nothing more and shows the sign-in page.
4. Updating a machine keeps its running agents, as Desktop updates do today.

### 2.8 What is removed
- SSH links, user links, their invites, pairing, Settings pages and left pane section.
- From `network/build`: passphrases, device records, signed lists, checkpoints, the offline tool, the 15-minute borrowed browser
  and the `apps/web` interface.
- At first start after the update, saved links are deleted and one notice says "Links have been replaced by your network." It
  names the linked machines, each with its install command, the people, each with **Invite**, and any undelivered messages. It
  opens once in either view, then stays in Machines until each is connected or dismissed. Running agents continue.

### 2.9 Folder browser (owner, 2026-12-22; boards NT3_12, NT3_13, NT3_15, NT6_05)
1. One component, in the browser and Desktop, picks a folder on any machine the person may start agents on. For this computer,
   Desktop keeps the system dialog.
2. It replaces the content of the New agent dialog; Back returns with everything filled in. It also serves **Add folder** on a
   remote session. It opens at the last folder used on the chosen machine, else Home. A late answer about that folder is asked for again, and if it stays late, Home opens and says so.
3. Left: Recent on that machine, Home, and its drives or root. Right: a clickable path, then folders only. A folder also shows its
   branch and how many agents run there; these load later and never delay the names.
4. Header icons: search below this folder, new folder, and show hidden folders (off by default, remembered per person).
5. The button chooses the selected folder, or the open one when none is selected. The footer shows the full path.
6. A failure keeps the last list and path and says which it is (§8). Folders refused to that person (§3) show disabled, with why.

### 2.10 Current behavior

| Claim about today | How it was measured | Status |
|---|---|---|
| Desktop has no account or network screen; joining is command line only and refuses Windows; the web app has only session terminals, Library and devices | Search of `apps/desktop`, enrollment tool run and 54 web views captured, at b64e7614 | Measured |
| The engine serves another machine file list, read, write and watch, read-only Git, and settings. Branch switching, rename, delete, search, language and preview run only in Desktop | `remote-operations/*-serve.ts`, `link-protocol.ts`, `apps/desktop/main` | Source read; ASSUMED until run |
| The remote folder picker shows one message for every failure, then an empty list with no way back; it lists children one by one and drops those it can't open | `remote-folder-picker.tsx`, `listRemoteFolders` in `app.tsx`, `folder-list.ts` | Source read; reproduce first and keep as the red test |
| Remote file access refuses `.env*`, `.claude*`, `.ssh`, `.git`, `.codex`, `.cursor`, but not `.npmrc`, `*.pem`, `.aws` and similar | `packages/workspace/network/fs-deny.ts` | Source read; ASSUMED until run |

## 3. Data / interface contract

**Stored in Conduit Cloud:** account (provider identity, name, picture, email), passkeys, networks, devices, machine names and
last seen, spaces and what is in them, the session directory (title, space, harness, state, opened by, machine, and how many
questions are open: a number only, never told to someone who may only view), how many questions of other machines' agents wait
on each machine (a number only, told only to its owner), connections
between sessions (kind, task id, state, last activity), sealed undelivered messages, a security log, and what the other two specs
add: roles, grants, invites, Activity and the Library.

**Never stored or logged:** a session's terminal output, files, diffs or prompts; readable messages; model logins.

```ts
type Connection = { kind: 'leads' | 'messages'; from: SessionId; to: SessionId; taskId?: TaskId;
  state: 'active' | 'done' | 'cancelled'; lastActivity: UtcTime };
type Task = { id: TaskId; chain: SessionId[] /* first is the origin; ≤ 8, no repeats */ };
```

| Tool | New arguments | Effect |
|---|---|---|
| `open_session`, `send_message` with a task | `parentTask`: an active task id, or `none`. Required when the caller has active tasks | Starts a task. The engine fills in the chain; an agent can't. `none` starts a separate one, shown as such |
| `submit_worker_report` (exists) | `task` | Ends the task as done |
| `cancel_task` | `task` | Ends it as cancelled; only the agent that gave it, or its person |

**Folder browser.** List: `{path | null, hidden}` returns `{path, parent, home, roots, entries: [{name, path, access: 'ok' |
'denied' | 'blocked'}], truncated}`, or `offline`, `denied`, `not-found`, `not-a-folder`, `blocked` or `timeout`. The machine
builds every path; clients never join strings. It reads children in parallel, with a cap. It checks access to the first 64
folders before answering; the rest are listed as `ok` unless their name is blocked, and their details say whether they open.
Details, search and new folder are separate requests. Search can be cancelled, skips blocked folders, and is bounded in depth, results and time. New folder refuses
separators and existing names.

**Invariants**
- Browsing folders needs the right to start agents on that machine: its owner, or **Control and start**. View or Control of a
  session never gives it. The machine checks every request. Paths and names are never stored in the cloud or logged.
- The target engine checks every remote action against current access. Hiding a button is not a check.
- A session, machine and person each have one identity in every view and network.
- My own client gets the same file access on my remote machine as on my local one. Other people and routed agent calls never get
  files refused by `fs-deny.ts` or the Library's never-served list, or Conduit's data folder.
- "My machine" means the engine of one system user. Two people sharing a computer have two machines.
- A session name is never taken from a prompt unless its person sets it.

**Errors the client tells apart:** signed out · no access · machine offline · machine needs an update · Conduit Cloud unreachable
· session ended · someone else has control. Agents also get `would_loop` (and §13 row 7).

## 4. Edge cases & failure modes

| Condition | Expected behavior / recovery |
|---|---|
| Browser closed during sign-in | Desktop returns to **Sign in** on Cancel or after 10 minutes; nothing half-joined |
| Same email from GitHub and Google | Says an account exists and asks for its first provider or passkey. Only then are they joined. Nothing opens before that |
| Provider account lost | Use the other provider or a passkey. With neither, contact support |
| This system user's engine already belongs to another person | Refused, naming the owner, who must remove it first from any of their devices |
| Recipient's key changed while a message waits | The sender's engine seals it again; if the sender is gone, its person gets it back as undelivered |
| Machine sleeps or drops | Offline within 45 seconds, last state kept, actions disabled with the reason, returns by itself |
| Conduit Cloud unreachable | Desktop keeps local work and shows a banner. The browser keeps the last list, dimmed, and retries |
| Engine older than the client | Session stays viewable if it can; otherwise **Update Conduit on {machine}** |
| Connection lost while typing | Typing pauses; unsent keys are not replayed later |
| Start with an unknown outcome | Row says **Checking**; it settles to started or failed, never two |
| File changed on the machine while edited here | The existing conflict prompt; never a silent overwrite |
| Mailbox full (64 MB per recipient) | New messages are refused with the reason; accepted ones are kept |
| 500 sessions, 20 machines | First rows within 1 second; search and scroll respond within 100 ms |

## 5. Defaults vs. settings

| Decision | Default | Configurable? | Rationale |
|---|---|---|---|
| Machine joins on Desktop sign-in | Yes | Per machine: remote access off | One step is the point |
| Engine starts with the machine | On | Yes | Otherwise it disappears after a restart |
| Group and sort | Lead, recent | Per space | Helpers stay with their lead |
| Agents across my own machines | Allowed | Existing agent permission profiles | N-D8 |
| Alerts | My sessions and those I control | Existing notification settings | No alerts for other people's work |
| Browser sign-in length | 30 days after last use | No | Sign out covers shared computers |

## 6. Scope

**One release (N-D11).** Everything in this spec, People and access, and Library. The plan may order the build, but nothing is
released early, marked "later" or dropped without the owner.

**Browser differences that stay:** no tray, global shortcut or start with the computer; browser notifications in place of system
ones; web tabs open as browser tabs; no system folder dialog. Any other gap needs the owner's approval. **On a phone,** every
screen works at 390 px, and the terminal has a key bar for Esc, Tab, Ctrl and arrows.

**Design gate.** Each screen in §8 needs an owner-approved board on the
[design canvas](https://claude.ai/artifact/Uxi8ZiJTXqXt6GEcttbz6J), saved as `design/reference/network/<scene>.png`, before
it is built. A builder without one stops and asks.

## 7. Acceptance criteria

**EARS**
- When a first-time visitor returns from GitHub or Google, the client shall show their own network. When sign-in started in
  Desktop completes, the computer shall appear in other open clients within 5 seconds.
- While signed out, Desktop shall run, open and control local sessions as before.
- A double press or a retried request shall have one result: never a second session, machine or message.
- When a session is clicked, the client shall show its live terminal within 2 seconds on a 50 ms connection, having requested none
  of its content earlier.
- The browser and Desktop shall offer the same actions, except those listed in §6. The plan lists every Desktop action, and a test
  checks each in both clients.
- When access ends or a device or machine is removed, live views shall close and the next action be refused within 5 seconds.
- If an engine loses Conduit Cloud, then it shall refuse remote actions within 60 seconds and keep local sessions going. With
  remote access off, it shall refuse them at once.
- If a task would return to an agent in its chain, then the engine shall refuse with `would_loop` and point to messaging the lead.
- Nothing shall ask a person for a key, passphrase, server address, device ID, JSON or configuration path, or for any command but
  the install command and `conduit login`, `logout`, `status`.
- After an end-to-end run, a marker put in a terminal, file, message and folder name shall not be in the cloud's storage or logs.
- When this version first starts, saved links shall be gone and no link screen reachable.
- Every flow in §2 shall be completable with only a keyboard, and at 390 px wide.
- When another agent is picked, everything right of the left pane shall show it; in the app bar only where you are shall change.
- Dashboard shall show no agent bar, bottom bar or right pane, and only one way to switch sections.
- Every control in today's Editor except links shall be reachable where UX §5 puts it.
- Needs you shall open only on a person's action, in either view, and its count shall equal its open rows.
- If a connect code is used or expired, or a request for control has lapsed, then nothing shall change.
- When a worker's machine goes offline or returns, its lead shall be told. An undelivered message shall return after 30 days.
- An agent started from the folder browser shall run in the folder shown, on Windows and POSIX, through symlinks and with spaces
  or non-Latin names. People who can't start agents there shall be refused every request.
- For a 1,000-folder directory the machine shall send the first names within 300 ms. When listing fails, the last list shall stay
  and the message shall name the failure; offline shall recover by itself.

**Gherkin**
```gherkin
Feature: Network core
  Scenario: From nothing to controlling my computer in a browser
    Given Desktop with one running agent and no Conduit account
    When I choose Sign in and continue with GitHub
    And I open the web client in that browser
    Then I see that agent in Dashboard
    When I click it and type
    Then the agent receives it
    And I can open a file it changed and see the diff

  Scenario: A server with no screen
    Given a Linux machine without Conduit
    When I run the install command and confirm the code on my phone
    Then the machine appears in my network with its agent CLIs listed
    When I install and sign in to Codex from its page
    Then I can start a Codex agent there from the browser

  Scenario: Agents lead each other across machines
    Given agent 1 on machine A leads agent 4 on machine B
    When agent 5 on machine B gives agent 2 on machine A a task
    Then each lead's row counts the agent it leads
    And each report reaches its own lead once

  Scenario: The worker finishes while the lead is asleep
    Given agent 1's machine is offline
    When agent 4 reports and machine B is then switched off
    And machine A returns
    Then agent 1 receives the report once
```

**Before release:** the owner completes the first two scenarios on their own machines and phone.

## 8. State catalog (UI)

| Component | State | What the user sees | Action |
|---|---|---|---|
| Sign-in | Ready / already signed in / working / failed | Three choices / account and computer name / button busy / "GitHub didn't complete the sign-in." | Continue / Continue as {name}, Use another account / none / Try again |
| Connect page | Ready / done / expired | §2.3 details / "{machine} is connected." / "This code has expired." | Connect, Cancel / Open Conduit / Get a new code |
| View switch | Signed in / signed out | Current view pressed / not shown | Switch / none |
| Needs you | None / some / can't load | "Nothing needs you" / count and list / reason | none / Open / Retry |
| Picture menu | Here / away / signed out | Picture / moon and until when / blank person | Away, Settings, Sign out / I'm back / Away, Settings, Sign in |
| App update | None / downloading / ready | No icon / progress / "Update ready" | none / none / Relaunch |
| Editor | Nothing picked | Left pane and the empty centre; no tabs, agent bar, right pane or bottom bar | New agent |
| Right pane | Open / closed | Rail and panel, one card / rail alone, counts kept | Pick the open icon to close / Pick any icon |
| Narrow window | 1024 px and up / below / phone | Every zone fits / §13 row 3 / Dashboard's sections as tabs at the bottom; a session's Terminal, Files, Changes and Messages as tabs at its top, with Back (NT6 boards) | As at full width |
| Agents | First run / no agents | "Add your first machine" / "No agents" | Add your first machine / New agent |
| | Loading / partial / no match / cloud unreachable | Skeleton rows / rows as machines answer / "Nothing matches" / banner, dimmed list | none / none / Clear filters / Retry |
| Space page | Populated / no agents / no Library items | People, agents, items / "No agents in {space}" / section hidden | Open, Share / Add agent / none |
| Session | Connecting / in control / watching | "Connecting to {machine}" / terminal live / agent bar: their picture; typing off | Cancel / Release / Take control |
| | Control asked | "{person} wants control" with 30 seconds | Allow, Keep |
| | Reconnecting / offline / ended | Last screen, typing off / bottom bar: "{machine} · offline"; "Offline for {time}" over the terminal; agent bar off; the panel says "{machine} is offline" / "This session ended" | none / Dashboard / Start again |
| Files, changes | Loading / failed / save failed | Skeleton / reason / edit kept, reason | none / Retry / Retry |
| Machines | Online / offline / update needed / no agent CLIs | No mark / offline icon, card dimmed / the button alone / "No agents installed" | Open / Remove / Update / Install |
| New agent | No CLI / not signed in / folder missing / failed | The reason beside the field, values kept | Install / Sign in / Browse / Retry |
| Folder browser | Loading / no folders | Skeleton rows / "No folders here", still selectable | Back / New folder |
| | Offline / no permission / gone / timed out | Last list, dimmed / each its own message, last list kept | none / Go up / Go up / Try again |
| Add machine | Ready / waiting / connected | Command / spinner, "Waiting" / its name | Copy / Cancel / Open |
| Installer | Download failed / offline / not started / code expired | One line with the cause and what to run next | Run again |
| Account | Populated / delete | Name, providers, passkeys, devices with this one marked / what is lost, networks to hand over | Add passkey, Sign out / Delete account |
| Settings machine picker | Online / offline | Settings of that machine / "Offline", read-only | Switch |
| Links replaced | Signed out / signed in | Former linked machines, people and undelivered messages | Sign in / Copy command, Invite, Dismiss |

## 9. Interaction inventory (UI)

| Component | Actions | Pointer | Keyboard | Touch | Context menu | ARIA |
|---|---|---|---|---|---|---|
| View switch | Dashboard, Editor | Click | Tab, Enter or Space; a shortcut. Focus stays on it | Tap | none | `group` "View" of named `aria-pressed` buttons |
| Bell and list | Open, answer, close | Click | Enter opens, arrows move, Enter answers, Esc returns to the bell | Tap | none | `button` "Needs you, {n}", `aria-expanded`; non-modal `dialog` with a `list` |
| Picture | Open, choose | Click | Enter, arrows, Esc | Tap | none | `menu`; away is in the button's name |
| Right pane rail | Open or close a panel | Click | Tab to it, arrows, Enter | Tap | none | vertical `toolbar` of `aria-pressed` buttons with `aria-controls`; counts in names |
| Dashboard navigation | Pick a section or space | Click | Tab, arrows, Enter; focus stays on it | Tap | Space: same actions as its header | `navigation` list, `aria-current="page"`, `aria-expanded` |
| Search, Filter, Sort | Open, choose, clear | Click | Enter, arrows, Esc | Tap | none | `menu` with `menuitemcheckbox` and `menuitemradio` |
| Folder list | Select, open, go up, find, edit path | Click selects; double-click opens; path is clickable | Arrows; Enter or Right opens; Left or Backspace goes up; typing finds; Ctrl/Cmd+L edits the path (§13 row 9) | Tap opens; the bottom button chooses the open folder | none | `listbox`; refused folders `aria-disabled` with the reason |
| Session row | Attach, rename, move, share, stop | Click; drag to a space | Arrows, Enter; Move to… | Tap; long press | Same actions | `treeitem`, level, expanded |
| Control button | Take, release, allow | Click | Existing shortcut | Tap | Session menu | `button`; change announced |
| Terminal | Type, scroll, copy | As today | As today; documented key to leave | Key bar | As today | As today |
| Remove machine, sign out, stop | Confirm, naming the effect | Click | Enter, Esc | Tap | On the row | `alertdialog` |

## 10. Accessibility & i18n (UI)

- WCAG 2.2 AA. Visible focus, including in high contrast. Focus returns to what opened a dialog; attaching focuses the terminal.
- Named landmarks, in order: app bar, left pane or navigation, centre or section, right pane, bottom bar.
- Announced politely: connected, control changed, machine offline or back, new request, copied; never terminal output.
- An icon alone has a tooltip and an accessible name. No state, person, machine or connection relies on colour alone.
- Browser shortcuts win over ours; each clash gets an alternative, listed in Shortcuts.
- Reduced motion stops animation. Targets are at least 24 px, 44 px on a phone.
- Strings externalized, with plurals and locale dates and sorting. Times stored in UTC. Layouts allow 30% longer text and mirror
  for right-to-left; terminals and code stay left-to-right.

## 11. Design tokens (UI)

Existing tokens. New roles: `person-marker`, `machine-marker`, `state-offline`, `control-mine`, `control-other`,
`connection-leads`, `connection-messages`. Sign-in and Connect follow the system's light or dark setting.

## 12. Assumptions

1. A passkey is added after a provider sign-in, so losing a device never locks a person out. Whoever holds the provider account
   controls that person's machines; sign-in notices and Devices are the protection.
2. The plan decides what to reuse from `network/build`. Messages count as a connection for 24 hours after the last one.

## 13. Decisions Needed

| # | Severity | Decision | Default until answered |
|---|---|---|---|
| 1 | high | The owner supplies the web address, GitHub and Google app registrations, email sender and support address | Build against test registrations; can't release without them |
| 2 | high | Running cost of Conduit Cloud, estimated in the plan | The server stays off until approved |
| 3 | medium | Layout between a phone and 1024 px | The left pane and the right panel open over the centre, one at a time; the rail stays |
| 4 | low | Default shortcut for the view switch | None; it can be set in Shortcuts |
| 5 | settled | Folders Conduit refuses, on my own machine | §3 holds: locked only for other people and agents. Board NT3_15 shows this on another person's machine |
| 6 | low | Messages from agents that aren't picked | An unread mark on their row in the left pane; Messages keeps its scope menu, starting at the picked agent |
| 7 | low | Error for a ninth agent in a chain, and for a missing `parentTask` | `chain_too_long`, `task_required` |
| 8 | low | A browser page older than Conduit Cloud | The app update icon offers **Reload** |
| 9 | low | Ctrl/Cmd+L belongs to the browser (§10) | In a browser, an edit icon on the path, or typing `/` or `~` |
| 10 | medium | **Add folder** on a shared session widens what others there can reach | Only the machine's owner can add it, after "Everyone with access to this session can see this folder" |
| 11 | low | Folder browser limits | 5,000 rows; search 8 levels, 200 results, 10 seconds; a listing times out after 10 seconds |
