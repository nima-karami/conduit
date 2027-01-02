# Changelog

All notable user-facing changes to Conduit. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Internal run artifacts
(build reports, audits, retrospectives) live in `docs/runs/`, not here.

## [Unreleased]

### Changed

- An agent that leads many others no longer has to wait after 10 actions in a minute: it may now take 60, of which 20 can open sessions or terminals.
- **Machine** keeps the name agents see, remote access, startup, terminal settings and trusted folders together. Turning off remote access asks first. Settings on the web lets you pick a machine.
- **Agents** shows what each program needs in a side panel. You can review setup changes, remove a project entry, choose what follows a usage limit and edit `agents.json`.
- In Settings → Permissions, roles open on their own page. You can stage changes to roles and agents, see which agents and recent requests they affect, and apply the changes together. Grants and Activity have their own tables, and Activity filters are grouped under one button.
- Settings search can change a matching preference where you found it. In Appearance, **View background** shows the live scene by itself and lets you change its background and color.
- Appearance has one **Animations** switch, plus fields for editor and terminal text size. Reset all resets this app’s preferences and leaves machine settings in place.
- Release notes in Settings → About show every version on one scrolling page. About also shows when an update is ready.
- Editor and terminal size fields keep an out-of-range value on screen with the allowed range, so you can correct it or press Escape to restore the saved value.

### Fixed

- When one terminal stops a search, the others are still searched.
- Shortcuts names the other actions that use the same keys when a binding clashes.
- Settings of another machine come back by themselves once it is reachable again after a lost connection.
- Background previews in Appearance stay within the pane when text is enlarged.

## [0.87.0] — 2026-12-30

### Added

- Search in the top bar also finds text in files and in terminals, and agents and files on your other machines. Start with a sign to search one kind: `@` agents, `/` files, `#` text in files, `$` terminals, `>` commands, and `~` before any of them for one machine only. Clearing a terminal empties only your own view of it, so people you share the agent with can still find and see that text.

### Changed

- The bell lists what needs you first, with unread news below it. Turn on History to see read conversations and answered requests. Use Mark all read in the bell or Messages, with five seconds to undo.
- Messages puts New message and the Unread, Urgent and This agent filters above the list. Open the menu on a row to snooze or mute it where your machine supports it.
- Settings are sorted anew into **You**, **This app** and the machine you pick, with pages for **Machine**, **Agents** and **Permissions** in place of Agents and launchers, Usage limits and MCP. A search at the top finds a setting, also by its old name, and the Library page is in the list only while you are signed out.
- After a crash or a restart of the computer, sessions that were running can start again by themselves: Claude Code and Codex continue their conversation, and a terminal opens empty in its folder. They come back one after another, the one on screen first, and wait for you. This is the setting **Relaunch unfinished sessions on startup**. It is on by default. It no longer runs the command of a terminal again, and it also works while Conduit stays open. A session that is lost again within 15 minutes waits until you start it.
- In Files and Changes, each folder's name is now a heading: larger and bold, with a line under it and more space above.
- Files, Changes and Review are redrawn. The Changes count and its Filter, Review and Git actions buttons sit in the panel's title row, and **Refresh changes** moved into Git actions. Staged and Not staged can be folded, reviewed and staged or unstaged from their own line. Rows, repo headings and folders have a **⋯** menu, and each repository folder in Files shows its branch.

### Fixed

- Searching in Files with include or exclude patterns stays fast, whatever the pattern.
- Searching in Files for long text, such as a selection of many lines, stays fast and works at any length up to 262,144 characters. A longer one is refused with a message.
- Output of a program can no longer hold up Conduit.
- With **Relaunch unfinished sessions on startup** on, Conduit started every session that wasn't running, also ones that had ended by themselves and all of them after **Quit and stop all agents**. Now only sessions that were running when they were lost start again.

## [0.86.0] — 2026-12-30

### Added

- Four more animated backgrounds: Mist on the ridges, Night dunes, Star trails and Paper lantern. Choose one in **Settings > Appearance > Background**, each in its own colours.

### Changed

- While a terminal connects, still water in the shape of its lines shows where the output will appear.
- While a folder or a list of changes loads for the first time, its heading fills with water, and the rows then slide out from under it. While a file opens from another machine, the bar with its name does the same, and says how much of a large picture or PDF has arrived.
- Large Markdown files open faster: Conduit reads a file once instead of twice.
- Numbers on the bell and on the Changes and Messages buttons sit on the icon's corner and stop at **99+**. A screen reader reads the number as part of the button's name.
- The edges you drag (the side panels, two editors and History) look and behave the same. They light up near the pointer, work with the keyboard, and go back to their default size on a double-click. Escape cancels a drag, and dragging a side panel well under its smallest width closes it.

### Fixed

- In a browser, Conduit asks to send notifications only when you turn them on in Settings, no longer while the page loads. If the browser refuses, the switch stays off and says so.
- The first start on a Mac after installing Conduit no longer stands still while the graphics card prepares the first picture. The start animation waits for the card for up to 0.3 seconds, and Conduit fades in when the card needs longer.
- When Codex asks a question on a screen of its own, Conduit no longer types new-message notices into the answer.
- Text you type to an agent on another machine no longer jumps back and forth when that machine is busy or the connection stalls. Letters stay until the agent shows something else, or for 5 seconds if it shows nothing. Before, they disappeared after 0.3 seconds and came back later. In a plain shell on another machine this can still happen.
- Letters typed on another machine no longer flicker or go missing for a moment while Claude Code or Codex redraws its screen.
- Letters you type just as a terminal on another machine opens or changes its size can go for a moment. They are sent as usual and show once the agent has drawn them.
- A file you had just saved could show its older text again for a moment, and typing right then could undo the save. When a picture changed twice in a row, its tab could stay on the older one.
- When you close a tab with **Save** and type while it is still saving, Conduit asks again instead of closing without the last words.
- Undo and redo in Files run one after the other. Pressing **Undo** twice quickly undoes two steps, and a file you create meanwhile can still be undone.
- A preference you change while Conduit is still starting no longer flips back.
- A machine's settings no longer show the old value for a while after you change one.
- With two windows open, changing a setting in one no longer undoes what you changed in the other.
- Add folder and Locate for an agent on another machine act on the agent you opened them for, also when you switch to another agent meanwhile.
- When you cut files while an earlier paste is still running, the new cut stays.
- The author shown beside a line of code can no longer come from an older version of the file.
- In the branch menu, **Enter** switches to the branch you chose, also when the list changes just before.
- Agent settings, such as the default agent, no longer flip back for a moment after you change them.
- A machine that goes offline while the list of machines loads no longer shows as online.
- When a timed message goes out while you edit it, the dialog says so, and offers to send it again instead of saving.
- An agent can always close the agents below it, here and on your other machines. Before, it had to wait after ten closes in a minute. When Conduit does tell an agent to wait, it now says for how many seconds.
- When Conduit has to start its background service, your sessions often show about a quarter of a second sooner. Before, Conduit could look for the service just before it was ready, and then waited half a second to look again.
- The moving icon of a Claude Code or Codex agent that works or waits for you no longer disappears or jumps for a split second now and then.
- The moving icons in the Agents list no longer start over when an agent moves up or down in the list.
- When all terminals end at once because the program that holds them stopped, Conduit's log now says so in one line, with the time and the number of sessions.
- A file on another machine opens at once while a large image or PDF from there is still loading. Before, it waited for all of it, for seconds. The large file itself can take up to about a second longer. Both machines need this version.
- In Files, a file or folder you had just made or renamed could vanish for a moment and come back, so a click or drag could land on the wrong row.
- A terminal on another machine opens at the size of your window. Before, it opened at that machine's size and changed a moment later, so an agent's input box folded and letters typed in that moment were hidden. The machine that runs the terminal needs this version.
- Agents at work no longer turn idle for a moment, and change places in the list, when Conduit's background service restarts. An agent that has stopped meanwhile turns idle once.
- On a slower computer, open terminals stay open when Conduit's background service restarts. Before, they could show **Session not running** for a moment and were then opened again.
- An agent just opened on another machine shows that machine's name at once, in the list and under **Move under…**. Before, it looked like one on this computer for a moment.
- When Conduit's background service takes too long to answer, for example right after your computer wakes, Conduit tries again by itself. Before, your terminals stayed paused until you clicked **Retry**.
- After this computer slept for more than a few minutes, an agent on another machine could stay behind "You are signed out" until you restarted Conduit, although you were still signed in. It now comes back by itself. The same goes for one that stopped because the machine or Conduit Cloud took too long to answer.
- One refused answer from Conduit Cloud no longer signs the whole window out. In a browser it also removed this browser from your account's devices.
- When another machine refuses you for a moment, for example just after it started, its agents stay on screen and come back by themselves. They close once Conduit Cloud confirms that you lost access. If remote access was turned off there, Conduit now says that instead of "You no longer have access".
- If your system's keychain isn't ready when Conduit starts, you are signed in again as soon as it is. Until then Conduit says that it can't read the sign-in. Starting a new sign-in and giving it up no longer deletes the one you had.
- After your computer wakes, Conduit notices sooner that a connection to other machines has died, and connects again.
- The load and icons of your machines, and the list of Library changes to approve, no longer stay missing after one request that failed. An agent on a machine that needed an update comes back within five minutes of it.
- Conduit in the browser now has a **Reload** button when it could not connect. An invite that is over or declined has a button to open Conduit, and after too many wrong codes you can try again on the same page. The view you last had open is saved again if saving it failed.
- Conduit's background service no longer stops when a language server or another program can't be started, for example because the computer has too many files open. Code help then shows that its server stopped.
- A short piece of a program's output can no longer take up gigabytes of memory, or hold up Conduit's background service.
- Conduit no longer stops when a terminal with long lines is resized.
- A full-screen program, such as an editor, Claude Code or Codex, keeps all its rows when you change the size of the window. Before, its terminal could show wrong lines or stop until you opened the window again.
- A terminal that can no longer draw is opened again by itself, with the text that Conduit has kept of it. What you had selected and how far you had scrolled up are lost then.

## [0.85.5] — 2026-12-29

### Changed

- Conduit starts out of its logo: the logo runs into the top bar and the panels follow one after another, in 1.7 seconds. You can click and type from the first moment. A reload, a second window and reduced motion get a short fade.
- Everything that loads looks the same: a soft outline of what is coming, under still water, that your content then rises through. A quick load shows nothing at all, and any click or key ends the effect at once.
- A button that is busy keeps its words and shows a moving drop.
- The buttons in a heading are always in sight, and only what you use often has one. The rest is in its **⋯** menu:
  - **Agents**, **Machines** and **People** in Dashboard have a Search button, and one **Sort and group** menu. **Share** for a space is in the space's menu.
  - **Search agents** is in the menu of the Agents panel, and **Search in files** in the one of Files.
  - **Files** has **Refresh** and **+** in its heading. **+** makes a new file or folder where you last were, or attaches a directory. A folder's own actions are in its menu.
- **Timed message…** is in an agent's **⋯** menu, which also says when the next one is sent. The bar shows a clock only while a message is waiting to be sent.
- A terminal that connects for the first time shows Conduit's logo instead of saying "Reconnecting".

### Fixed

- A menu has the colour of what it opens from again. The **Sort and group**, **Filter** and panel menus were lighter.
- **Jump to latest** in a terminal has a solid background, so the output under it no longer mixes with its words.

### Removed

- **Set icon…** for an agent. An agent always shows its program's icon, also where you chose another one before.

## [0.85.4] — 2026-12-29

### Fixed

- With several busy agents open from another machine, keys you type, new terminals and files get through again. In 0.85.3 they could wait for as long as the agents kept printing.

## [0.85.3] — 2026-12-29

### Added

- Conduit's log now records how long files, folders, diffs, the Changes list, terminals and agents take to open, on this machine and on others, and which step took the time. **Copy diagnostics** lists the ten slowest of the day. Names, paths and contents are left out, and the log stays on your computer.
- Settings → About lets you choose the versions this computer is offered. **Stable** is as before. **Preview** brings every change soon after it is made, and something may break. A Preview shows its label at the version, and What's new shows its notes.

### Changed

- **Reset all** in Settings now resets only your preferences, and says so. It no longer clears this computer's name, turns agent messaging back on, or brings back Conduit's permission rules that you removed from an agent's settings.
- An agent can close every session it leads, on any of your machines, whoever opened it and also while it is not on screen. If you set **Close session** to ask, to never, or to work only while on screen, that still counts. Unsaved files still stop a close.
- When an agent closes a session that has others below it, the answer names the ones that are still open. A list closes the lowest ones first, and can name sessions on other machines.

### Fixed

- On a Mac, a file that changes just as Conduit opens or closes a project no longer stays out of date in the file tree or in Changes.
- Code navigation no longer keeps an old view of a file when Conduit could have missed a change to it. Conduit then looks through the folder and tells the language server what is different.
- A signed-in machine still learns of changes to spaces, machines and sessions while its disk is full. Before, it kept the old list until the change could be saved.
- A file on another machine opens at once while agents work there. Before, it waited behind all other news from that machine, for seconds. Now a file you click goes first. The machine that has the file needs this version.

## [0.85.2] — 2026-12-28

### Fixed

- **Copy diagnostics** now starts with what went wrong, grouped and counted, and holds the last 24 hours of the app's, server's and supervisor's logs, and when the tray had a warning or an error.
- Leaving Settings while `agents.json` or `limit-rules.json` is still being saved no longer leaves the question **Discard unsaved changes?** open. Once the file is saved, Conduit goes where you were going.
- Going back from Settings no longer sometimes leaves a panel slowly sliding out of its place. It went on, and kept the graphics card busy, until the next change of page.
- A crash of Conduit or its server now leaves a record in its log, and errors are recorded by type and place, without their text. One error that keeps repeating no longer fills the log.
- Conduit's logs no longer grow without limit, and scrolling a terminal no longer fills the app's log. Each log keeps at most 25 MB and 30 days. Older ones are deleted the first time you start this version.
- Passwords, tokens and keys are now hidden in the background service's log as well as the app's, including ones inside a message or a folder name. Your home folder is written as `~`, so its path no longer shows your user name.
- Library keeps the file you chose, and an edit you are typing, while Conduit reconnects. Before, each attempt to reach Conduit Cloud could put you back at the first file.
- While a file or folder is moved or replaced, its temporary name `.conduit-moving-…` no longer shows in the file tree, in search or in quick open.
- A commit or file change made right after a project opens shows at once, instead of with the next change.
- A folder that is deleted right after it was added or located is shown as missing within seconds, also when it still looked present at the first check.
- When Conduit's background service can't finish its start, it ends, says why in its log, and is started again. Before, it stayed as it was and refused everything, for example after an update.
- A signed-in machine no longer stops when the disk is full at the moment a space changes or a subagent's machine goes offline.
- Agents, timed messages, spaces and requests that could not be saved, for example on a full disk, are saved within half a minute once it works again. Before, that waited for the next change, and a restart could forget them.
- An item whose move was cut off is still put back later when Conduit can't read its note about the move at that start. Before, the note was thrown away and the item stayed under a hidden name.
- An idle machine asks Conduit Cloud for the Library about once a minute instead of every 5 seconds. Changes still arrive at once.
- A terminal on another machine no longer shows its older text twice after the connection dropped, and it keeps the lines and the place you had. Text still shows twice when the program ended meanwhile.
- A timed message is no longer typed twice when Conduit restarts while sending it. A normal restart finishes the message first. After a crash it says **Maybe not delivered** in Needs you and in Timed messages, and is sent again only when you choose **Send again**.
- A timed message you cancel is not sent, also when it was waiting behind another one.
- The Library opens again after Conduit was stopped while setting it up for the first time.
- An agent that has a task of its own can again direct the subagents it opens on the same machine. It could not read their screens, and they took its instructions for those of a stranger. Subagents opened before this update are repaired too.
- **Locate** works for a missing folder of an agent on another machine. Choose the folder there, as with Add folder. Only the machine's owner can.
- For an agent on another machine, **Retry launch**, **Discard**, **Start new conversation** and closing the folder notice work. They always failed before.
- A missing folder on another machine shows its path without the machine's internal id.
- Turning auto-resume on or off, and answering a usage limit, work for an agent on another machine you own. They always failed before. Other people no longer see them.
- An agent on another machine can be told about folders you added while it runs. That always failed before.
- `list_machines` no longer has `survives_logout`. It was always empty.
- `list_sessions` no longer gives an empty home folder for a session on another machine. It leaves the folders out, because it doesn't know them.
- A machine that goes offline no longer stays shown as online when Conduit read the list of machines at that very moment.
- A file with unsaved changes no longer stays on “Loading” when you undo its rename right away.
- After you closed an agent, the keyboard focus no longer jumps to the first agent in the list when you go to another one. F2 could do nothing because of it.
- On a slow Windows computer, for example right after it starts, Conduit's network comes on as soon as Windows has checked who can read Conduit's files. Before, one check that took longer than 10 seconds left it off until the background service restarted.
- On Windows, Conduit starts PowerShell less often to check who can read its own files. The checks are the same.

## [0.85.1] — 2026-12-27

### Changed

- Conduit changes a file or folder only once it knows where it really is. When the system can't say, it tells you and leaves everything as it was.

### Fixed

- Files can be moved and opened on Windows drives that have no name of their own, such as RAM disks.
- The first save into a new folder with an accent in its name works on older Mac disk formats.
- An item whose move was cut off in an earlier version comes back once its project is open. If it can't, Conduit says where it is.
- Conduit Cloud answers a request that is too large and keeps running.
- Conduit no longer stops when it can't write to its log, for example on a full disk.
- Conduit uses far less data while agents work. A window that shows another machine got the whole list of its agents again at every step of an agent's moving status.
- A terminal's name no longer changes with the sign that an agent turns in front of its title while it works.
- Agents on another machine show their current name and state again after the connection dropped, also when none of them was on screen at that moment. They kept the old ones until you opened one.
- Only the owner of a machine can give an agent a lasting permission there; anyone else's answer counts once.
- Links inside a shared project no longer lead other people to files outside it.

## [0.85.0] — 2026-12-27

### Added

- Dialogs, notices, lists, groups, search fields, chips and switches move like the menus do: what opens grows out of what you pressed, and what you remove drains away while the rest closes up.
- **Motion** in Settings, Appearance: turn animations off, or keep only the calm ones.
- `list_machines` tells an agent what each machine has, how busy it is and which is the freest, so an agent with subagents can spread their work.

### Changed

- New agent can choose the machine for you: **Freest machine** picks the least busy one that has the program, and every machine in the list shows how busy it is.
- When you change view, panels become the next ones: two close along their seam, one parts into two, and what keeps its place stays still.
- Agents are one table. Click a column to sort by it, group by space, parent, machine, person, state or program, and choose which columns show. Phones keep their list.
- Machines are one table too. It shows how busy each machine is, how much memory it uses, its programs, running agents, owner and when it joined. Click a column to sort, group or filter the rows, and rename a machine or give it an icon in its row. The agents on a machine are listed on its own page.
- People, Roles and Activity are tables too, with sorting, grouping, filters and a choice of columns. Change a role in a person's row, and open a person beside the table. Phones keep their lists.
- What opens from the top bar has the bar's own colour and edge. Picking an agent no longer sends its icon flying to its tab.
- Tabs inside a page and choices between two or three views look and work the same everywhere.
- Lists and menus pour out of the field or button you press, stay one shape with it while they are open, and go back into it. The current choice has a check on the right.
- Search, sort, filter and more sit together at the top of every Dashboard page.
- The review of an agent's setup leaves the button you press as a drop, opens, and goes back into it. The agents below ride along when you open one.
- A Library collection you delete drains into its Undo notice, and goes back to its place when you undo it.

### Removed

- Away. What needs you waits under the bell.

### Fixed

- Search opens in the field you clicked: it widens in place with its icon and text, and narrows back when you close it.
- The folder names above an open file list their folder again when the file is on another machine.
- Adding a folder to an agent on another machine, removing one and making one its home work. They always failed before.
- Searching file contents with a pattern works on machines that run Conduit Lite.
- A tab you point at lights up as a shape of its own, with no stray line or corner beside the panel.
- An agent hears that a machine went offline or came back only once that has lasted a minute, not each time a sleeping laptop wakes for a second.
- In a project opened through a linked folder, a changed file no longer shows as entirely new, blame shows its lines, and HTML files open in the preview.
- Trusting a project opened through a linked folder works: Go, Python, Rust, C# and C++ features start there. The question shows the real folder too.
- HTML previews are confined more strictly.

## [0.84.0] — 2026-12-26

### Added

- Drag an agent onto another agent to make it that agent's subagent, also when the two are on different machines. It works in the sidebar and in the Dashboard, and “Move under…” in the menu does the same.
- When an agent is still working for a parent, Conduit asks whether to move it now or when it has finished. A move that waits shows on the row in the sidebar, whose menu can make it at once or cancel it.
- The agent, its new parent and its old parent are each told about a move.
- Files opens ready. Once an agent's terminal shows, Conduit quietly fetches the names of everything in its folders, so you can click through the whole tree without waiting for the other machine. New files appear in it by themselves.
- The five files that changed last open their diff at once from Changes. On a phone, or in a browser that asks to save data, only the names are fetched ahead.

### Changed

- Typing in a terminal on another machine shows each letter at once instead of after a round trip. Passwords are never shown.
- Holding a key down or typing fast on a slow connection no longer queues up key by key.
- When a filter hides a parent, its subagents show under the next parent up instead of at the top level.
- A folder you open in Files is read again each time, so it shows what changed since you last opened it. The list it already had shows at once.
- Files keeps its open folders when you hide the panel. The kept lists have a fixed memory limit and go when their agent is closed.
- The Dashboard groups agents by “Parent” instead of “Lead”.
- Moving an agent under another one on the same machine now makes that agent its real parent. The new parent's messages direct it, “Its subagents” permissions follow it, and the old parent no longer has either. Agents you had already moved keep their place, and that place now counts.
- Agents are told who their “parent” and “subagents” are. Lead and Worker are only permission roles.

### Fixed

- An open menu of choices follows changes: a machine that comes back can be picked in New agent without closing the menu first.
- An agent opened from another machine sits under its parent in the sidebar on both machines, also once you open it.
- An agent opened from another machine keeps its parent after Conduit restarts.

## [0.83.1] — 2026-12-26

### Fixed

- A machine that comes back online answers at once. Its folders and terminals could stay on “offline” for up to about 20 seconds more.
- Select all in a read-only Markdown page no longer gets lost when pressed right after a click.
- A new space no longer shows up twice for a moment.

## [0.83.0] — 2026-12-26

### Added

**One Conduit network**

- Sign in once with GitHub or Google and a passkey, and this computer joins your network. There is nothing else to set up. Conduit still works fully on this computer without an account.
- See the machines, agents and spaces of your network in one place, the same in Desktop and in a browser. The new Dashboard opens on the agents at work. A switch in the top bar takes you between the Dashboard and the Editor.
- Use Conduit from a browser, on a phone too: terminals, files, changes, review, messages, plans and settings of your machines. Open tabs return after a refresh.
- Add a machine without a screen by installing Conduit Engine on it with one command.
- Invite other people. They see only what you share with them: a machine, a space or a single agent, to view or to control. Use the ready-made roles or make your own. Before an agent goes into a shared space, Conduit shows who will see it.
- Taking away someone's access ends it at once. Each machine keeps its own record of refused attempts, and Activity shows when Control ends.
- Remote access to a machine is turned on only at that machine, and can be turned off from anywhere.
- Work with agents on your other machines as with those here: open their terminal, answer their questions, rename, move, duplicate, relaunch or end them, send files and timed messages, and give a running agent a task.
- Edit files on your other machines, with code help, search, Git and downloads. A save never replaces a version you haven't seen, and unsaved text survives a lost connection. A download carries on once the machine is back.
- Open web pages an agent serves on `localhost` of another machine. Forms work, you stay signed in, the tab is named by the page, and the page can’t reach your own `localhost` or local network.
- What an agent on another machine opens for you (a file, diff, review or web page) appears on the device you control it from, or the one you used last.
- Drop files, folders and pictures into the browser or a terminal on another machine.
- Messages reach people and agents on machines that are offline, with their files, once those machines return.
- **Take control** of a terminal that is in use on another device. Someone who may only view can ask for Control, and you answer under the bell.
- The Library can be shared with your network. Agents' proposals wait for your approval before they reach your machines, and folders on any of your machines can be connected to it.
- When Conduit Cloud can't be reached, the Library in Desktop shows this machine's saved copy, read only, with when it was last updated. What agents propose meanwhile is sent once the Cloud is back.
- A shared file that can run by itself, such as a Git hook or an editor task, waits in a connected folder until you accept it. Click it to compare it with your own version. Keep mine on a file you never had leaves it off this machine only.

**Everywhere**

- Everything that needs you is under the bell: questions, permission requests, access requests and Library changes.
- The Editor fits small windows and phones.
- Set up Conduit MCP from an agent's menu.
- Edit local markdown files right on the rendered page. Click anywhere and type. Ctrl+S saves, and auto-save works as it does in the source view. Only the blocks you change are rewritten; the rest of the file keeps its exact bytes. Ctrl+Shift+Up and Down move a block, task checkboxes toggle with a click, and Ctrl+click opens a link. An edit that can't be saved exactly shows a banner with Undo and Copy block text. Files Conduit can't save exactly (cut short, mixed line endings, invalid UTF-8) open read-only with a note saying why.
- Open Library settings directly from the command palette.
- Screen readers get names and roles for every control, and say when a file has unsaved changes. Faint text is easier to read, and small buttons are easier to hit.
- Press Delete on a file tab to close it. Focus moves to the next tab, so you can close several in a row.
- When remote access to a machine is turned back on, the next thing you open there works. No restart or refresh needed.

### Changed

- A new look, **Liquid Night**: dark panels over slowly moving colour. Pick Magenta, Violet, Ember or Lagoon in Settings, Appearance. The background keeps still when your system asks for less motion, and on a computer without a graphics card.
- Panels, menus and dialogs grow out of what you clicked and flow into each other when you change view. Nothing moves when your system asks for less motion.
- An agent's own icon shows its state: working, needs you, done or ended. Spaces are shown by name.
- What is selected looks the same everywhere: a soft tint in your colour. Scrollbars are slim and show when you point at a list.
- Settings no longer carry explanatory lines. Point at a setting to read more.
- Links to machines and people are replaced by the Conduit network. After the update Conduit tells you once and helps you sign in. Your agents, spaces and settings on this computer stay as they are.
- Permissions are the same for every way into a machine. After the update Conduit shows a short summary if one of your settings needs a new choice.
- Settings fill the window and are found under your picture, together with Away and Sign out.
- Messages follow the agent you picked, and each agent keeps its own unsent text.
- Copied paths are always plain paths.
- Plans keep your edits when a save fails, and save them again by themselves.
- Stopping an agent or closing Conduit asks about unsaved text first.
- Two windows can search at the same time, and a search that couldn't run says so.

### Removed

- Boards, with their card specs, queue and pipeline settings, and the Architecture view. The files they kept in a project's `.conduit` folder are left as they are. Plans and their diagrams stay.
- SSH links and links to other people.
- The Aero, Neon and light themes, with Flow, custom shaders and the moving Neon sweep. Conduit opens in Liquid Night after the update. Your fonts, density and other settings stay.
- The Skills tab and bundled skill installer are gone. Agent Setup still connects MCP and configures session-start hooks. It leaves existing skill files untouched.

### Fixed

- Heavy output in agents you are not looking at no longer freezes the window after a restart.
- A picture or PDF whose file changed while its agent was out of view is current when you come back to it.
- On Windows 11, a line you are still typing wraps when its terminal gets narrower. Before, its end was cut off.
- Go to Definition always finishes. Before, a jump made while a project was still loading could stay on “Resolving…” for good.
- Clicking an agent always opens it. Before, the click could be lost when another agent changed state at that moment and moved the list.
- On Linux and Mac, an agent you start again keeps all its earlier output. Before, the last screen of it was erased.
- Conduit reopens on the tab you picked last, also when you quit right after picking it.
- On Windows, linking a Codex thread to its agent works. Before, it could answer that the thread could not be linked.
- A new paragraph typed in a plan is saved. Before, it could disappear when you switched tabs.
- After you start an agent, what you type goes to its terminal. Before, the first keys could be lost.
- Closing a dialog with Enter no longer presses the button behind it.
- Files no longer jump back for a moment after you create or rename something.
- Needs you says when Conduit Cloud can't be reached instead of "Nothing needs you".
- Permission prompts name the agent and say what it wants in plain words. The tool and its arguments are one click away.
- A page that doesn't load says why in words. The error code can be copied.
- The Messages badge counts only messages its list shows.
- Claude Code started in a Conduit that was itself opened from a Conduit agent's terminal gets its session details again.
- An agent that has ended shows what it printed last, also after Conduit restarts.
- In Needs you, an agent's name stays readable on a narrow row; the labels after it move to the next
  line.
- Review notes are no longer lost for agents in a subfolder or after the background service restarts.
- Pinned repositories stay pinned after a restart.
- A list of changed files no longer goes stale after a repository changes, and changes show for projects opened through a linked folder.
- Commits open and compare in SHA-256 repositories.
- A move that was interrupted is put right at the next start.
- Relaunch from the sidebar puts the keyboard in that terminal.
- Cut, Paste and Select All in the editor's menu work.
- The buttons of a change opened from the editor's margin react to clicks.
- Desktop opens project documents from a `.conduit` folder that is linked from elsewhere.
- An upload that replaces a file puts the old file in the trash.
- Moving or copying files never overwrites a file that gets the same name at the same moment, and a move to another drive keeps the original if it changed during the move.
- When a move or copy with Replace fails, the item it would replace stays where it was. If only the last step fails, the message says that it is in the trash.
- A folder that holds an open project can no longer be renamed or deleted from the explorer.
- When the background service restarts, a save that was on its way no longer reports that the file changed on disk, and a folder that was opening in the explorer no longer stays empty.
- Choosing Replace when you drag a file or folder in the explorer now puts the old one in the trash. Before, it was deleted for good.
- Opening a named pipe in the editor shows an error instead of holding up every other file.
- On Linux and Windows, Undo while a dialog button has focus no longer reverses a file operation.
- A callout marker such as `> [!NOTE]` shows as a callout even when the file also defines a link named `[!NOTE]`. Before, the link definition won.
- Note, Tip, Important, Warning and Caution callouts (`> [!NOTE]`) in rendered markdown show as coloured boxes with their icon again. Before, they showed as a plain paragraph with the label as text.

## [0.82.3] — 2026-12-25

### Fixed

- A tall image opens whole and centred. Before, it could slide down with its bottom out of view.
- Go to Definition on an import Conduit can't find now tells you so while files are still being indexed, instead of saying it couldn't resolve in time.
- Keys typed just as a restored terminal reopens are no longer lost.
- Autosave in the plan editor no longer overwrites a change an agent made to the plan while you were typing. Conduit asks which version to keep. If Conduit can't read the plan file (it is locked, over 2 MB or not valid UTF-8), it now reports a failed save instead of replacing the file.
- Bash terminals no longer show stray quotes before the prompt, and Files and Changes follow `cd` in them. A `PROMPT_COMMAND` you already had keeps working.
- Opening a folder or file from the OS no longer shows two "Open in Conduit" dialogs when an error appears while it is open, as it can while the background service is still starting.
- Typing or pasting a ref into a Compare field no longer closes its suggestions, so Enter picks it instead of putting the old value back.
- A scheduled or auto-resume message no longer presses Enter before the agent has shown the pasted text, which could leave a long message unsent. If the agent shows nothing at all, Conduit waits up to 5 seconds before pressing Enter.
- When Changes is open as a session starts, Conduit counts each repo's changed lines once instead of twice.
- The New session folder list shows the branch even when Git is slow to reply, and says when it couldn't read the folder or branch.
- Changes refreshes after an agent turn even if its session was hidden before the first Git scan.
- Clicking a file in Review keeps it in view while earlier diffs load.
- In Review's source menu, **Compare refs…** is now above the commits, so it no longer moves as you click it.
- Compare keeps its branch and tag fields when only the commit history fails to load, with Retry beside them.
- Compare waits for Git on busy machines and offers Retry if it cannot load refs or commit history.
- When Git cannot read a diff, the tab shows an error and offers Retry.
- Keys typed while the background service is away are kept, and you can send them once it is back.
- On Windows, saving a file no longer fails when something holds the file open for a moment.
- **Open source** and **Open preview** on a web page work in a split pane.
- Dialogs open faster on a computer without a graphics card.
- On Windows, an agent program installed while Conduit runs is found without a restart.
- On Windows, **Open source** on a web page shows its source also when the folder was opened with forward slashes.

## [0.82.2] — 2026-12-20

### Fixed

- Mac downloads are published again. A signing problem in the release build blocked the 0.82.0 and 0.82.1 Mac files.

## [0.82.1] — 2026-12-20

### Fixed

- Conduit’s window no longer uses more and more memory the longer it stays open with another machine linked.
- A Review tab left open while files change no longer uses more memory with every change.
- Two linked machines no longer keep sending each other the same status while idle.
- Closed terminals give their memory back.
- Conduit does less work to keep the Messages list up to date.
- Unread threads in **Needs you** are now in time order with everything else.
- Taking the size of a terminal on a linked machine resizes its program once, straight to the final size.
- Busy terminals write far less to your disk. Stopping or updating Conduit still saves their latest output.

## [0.82.0] — 2026-12-19

### Added

- Conduit for Apple silicon Macs updates itself: choose **Relaunch to update** and your sessions keep running. Install this version by hand once; later ones arrive in the app.
- Conduit has a full Mac menu bar. Menu shortcuts follow the ones you set in **Settings**, and ⌘W closes only what is in front.
- A menu bar icon on the Mac shows what needs you and opens it. Turn it off in **Settings › General**.
- The Dock icon shows how many requests need you, and bounces once for an urgent alert.
- Open a folder or file in Conduit from Finder, or drop it on the Dock icon.

### Changed

- On a Mac, closing the last window keeps Conduit and its sessions running. Click the Dock icon to bring the window back.
- The top bar on a Mac closes the gap for the window buttons in full screen.
- A failed update explains what happened in plain words.
- The search box, terminal tabs and every other button and field now use your theme’s font.

### Fixed

- ⌘ shortcuts work on a Mac while an agent such as Claude Code has the terminal.
- The editor menu names a change shortcut you rebound by its real keys, such as Ctrl+F7.
- The search box and sidebar names no longer cut off the bottoms of letters such as g and p.
- A terminal whose window was resized while you looked at something else comes back at its latest output, without a stray scrollbar.

## [0.81.1] — 2026-12-18

### Fixed

- A repo's branch no longer stays unknown in the Changes tab when git is slow to answer once; Conduit asks again on its own.
- A folder deleted right after you attach or relocate it now shows as missing instead of staying listed as present.

## [0.81.0] — 2026-12-17

### Added

- Add an Apple silicon Mac over SSH from Linux or Windows. If the Mac already runs Conduit, the link uses the desktop app’s existing server.
- Two linked machines can add each other over SSH and control each other’s terminals. Removing a machine from your list keeps any connection it opened to this computer.
- Linked machines can alert you when an agent finishes or needs you. Click the notification to open the session, or use **Mute alerts** on the machine’s page.
- Agents from linked machines appear in the Agents tree and search. Group or filter them by machine, and open their terminals from the same list. Offline agents stay visible with their last known information.
- Answer questions and permission requests from your linked machines in **Needs you**. Review the full action before allowing it, and see which machine answered.
- Spaces sync across your linked SSH machines. Conduit asks before starting or moving a session into a space when the change grants guest access or loosens a rule.
- Rename, move, close, relaunch, and start agents on your own SSH-linked machines from the Agents tree. Conduit asks before a move or start widens access.
- Pick a linked machine in **Settings** to change its defaults, agents, launchers, and usage-limit rules. When a link drops, Settings keeps its last values visible until you reconnect.

### Changed

- Messages and session monitoring, including alerts, are always on between your own linked machines. Existing links restore messaging and monitoring at startup. Manage a linked machine’s agent roles and permissions under **Settings → MCP**.

### Fixed

- Long names and paths wrap inside confirmation dialogs.
- A long name in the permissions drawer subtitle wraps instead of running past the drawer.
- Settings dropdowns fit narrow rows. Long dropdown options and standalone menu labels wrap.
- The editor checks CSS and JSON for mistakes and recognizes links in HTML source again.
- Closing a file diff no longer triggers an editor error.
- Plan comment and diagram pickers now have solid backgrounds so the text behind them stays hidden.
- Conduit waits until you stop typing in an agent's terminal before it types a new-messages notice there, so the notice never mixes into your line.
- A terminal opened by an agent now starts when you first view it, even if no window had shown it yet.
- Reconnect finds a linked machine’s running server after the old runtime folder has been cleaned up.
- A terminal open on linked machines uses the same rows and columns in every window. Typing, pasting, or choosing **Use this size** gives that window control of the grid.
- Linked machine sessions refresh as soon as the machine reconnects after a restart.
- A terminal that takes a moment to start no longer interrupts typing in a dialog or another pane.

## [0.80.3] — 2026-12-17

### Fixed

- Add a machine works from a Mac again. Conduit couldn't find a short enough folder for its SSH connection socket on macOS, so it never ran ssh and reported "Couldn't reach it over ssh".
- Add a machine works when Conduit's folder path contains a space or a %, as on Windows profiles like `C:\Users\First Last`. ssh split the socket path at the space, or read the % as one of its own codes, and refused to run.
- Open on a linked machine's session shows its live terminal even when no session is open on this computer. It stayed on "Point an agent at a directory" before.

## [0.80.2] — 2026-12-16

### Fixed

- The "Updated to" notice, the Search in files box, and the agent setup rows in Settings › MCP line up their text, buttons and icons on one middle. Before, each sat at its own height.

## [0.80.1] — 2026-12-15

### Fixed

- Conduit's new-message notices submit in Codex again. Recent Codex versions took the Enter as a new line, so the notice sat in the prompt until you pressed Enter.

## [0.80.0] — 2026-12-14

### Added

- Share skills, notes, and files from this computer with agents, including agents on your other machines. Library access is read-only and set by MCP role. Browse collections as a file tree, exclude items from their row menus, and check what each role can read with View as.

## [0.79.0] — 2026-12-12

### Added

- Drag files and folders, including multiple selections, from the Files tree. Dropping outside Conduit copies the items or links to them if the target offers that option. Dropping into another Conduit window imports a copy.
- Image diffs support linked zoom and pan in every mode, and a new A/B mode flips between Original and Changed in place. In Swipe, drag the divider line itself. Both versions show their dimensions and file size, with the difference.

### Fixed

- Changed images in Review fit inside their card: Swipe and Onion no longer collapse to nothing, and large images no longer open below the visible area. Commit and range reviews no longer show an image over 25 MB as deleted; they show a notice when an image is unreadable or exceeds 25 MB.

## [0.78.0] — 2026-12-11

### Added

- Copy an open image to the system clipboard from the image viewer’s right-click menu.
- Move agents under another session or back to top level from the Agents sidebar. Select multiple rows with the mouse or keyboard to move, relaunch, or close them together. Children of a closed parent stay together in the tree.
- Reopen closed tabs in their original session, position and editor group. Back and Forward follow split editor locations, and the command palette offers session switching and focus shortcuts.

### Fixed

- Tab, Shift+Tab, and Control chords such as Ctrl+Tab, Ctrl+Page Up/Down, Ctrl+1–9, and Ctrl+F
  stay in the focused terminal. Ctrl+Backquote moves focus to the visible editor or terminal tab
  button so you can use Conduit's shortcuts. The terminal context menu offers Find and Find in
  Files, which uses the selected terminal text. Terminal font size is adjustable in Settings.
- Paste or drop images into local and linked terminals. Conduit stages the image on the machine running the session so its terminal can use the file.
- On Linux, middle-clicking a tab no longer pastes the primary selection into the neighboring editor.
- The Settings button shows a gear instead of a sun-like icon.

## [0.77.1] — 2026-12-07

### Fixed

- Updated New link, pairing, person and machine pages, and Settings › Links to match their design. Settings and the machine page show the correct Drive permission, remote sessions show the configured agent name when available, and refusals explain why. Spaces, Agents, Links and the sidebar footer use the same divider.

## [0.77.0] — 2026-12-07

### Changed

- Links brings people and your SSH machines into one sidebar panel. Invites paste as one message, and each person’s tab lets you give access to individual sessions or a whole space, including sessions you start later.

## [0.76.0] — 2026-12-06

### Added

- Guest links: invite someone from the Machines sidebar, share chosen sessions with them, and exchange messages and files both ways in Messages. A guest sees only the sessions you share, under the label you give them, can always get a reply in a conversation they started, and loses access as soon as you remove the share.

## [0.75.1] — 2026-12-04

### Fixed

- After an app update, the terminal engine banner shows the version still running and lets you restart agents to use the new engine. The restart no longer times out when the old engine shuts down.

## [0.75.0] — 2026-12-04

### Added

- The sidebar shows what a reporting agent is doing or has finished. Needs you shows the
  agent’s prompt under Conduit’s heading and updates it in place. A sub-agent that reports a
  block can also raise Needs you.
- Claude sessions opened by Conduit receive their session handle and lead at startup, resume, and compaction. Agents can read the Conduit guide through MCP.
- Review and manage Conduit MCP entries, skills, and session-start hooks for your agent CLIs in Settings › MCP.

### Changed

- On Linux and macOS, processes deliberately detached with tools such as `nohup` or `setsid`
  can keep running after their terminal closes.

### Fixed

- Updated the terminal runtime to fix lost output during bursts of coloured text, panes freezing
  while terminal state saves, and blank panes after a crash shortly after a core restart.

### Security

- Updated DOMPurify, cross-spawn, and tar to address security advisories in the renderer and build tooling.

## [0.74.3] — 2026-11-30

### Fixed

- Relaunch shows Claude’s startup prompts and resumes the conversation you were using, including
  conversations switched after a Conduit restart.

## [0.74.2] — 2026-11-23

### Fixed

- Drop editor tabs and docked panels before or after an item by dragging to the corresponding
  half. The accent line shows the insertion point, including the first and last positions.

## [0.74.1] — 2026-11-23

### Changed

- **Every Space shows how many agents it holds.** Each row in Spaces now reads like All, for
  example "3 agents", instead of mixing a count with branch names.
- **No blue dot on the ⋯ menus.** The Agents and Spaces ⋯ buttons no longer show a dot when
  their sort, group or filter isn't the default; the dot covered the button.

## [0.74.0] — 2026-11-21

### Added

- **Open in Conduit lets you choose where things go.** Opening a folder or file from the file
  manager shows a picker: an existing session (any running session, for a file), or a new one
  with the agent and project you pick, in this window or a new one. Your last choice is ready, so
  Enter opens it. Settings can skip the picker.
- **Open in Conduit on Linux.** GNOME Files, Dolphin, Nemo and Thunar get an Open in Conduit
  item, and Conduit is listed under Open With. GNOME Files needs `python3-nautilus` for the
  top-level item. A Settings switch turns the menu items on or off on Linux and Windows, and an
  off choice stays off after updates.

## [0.73.0] — 2026-11-20

### Changed

- Agent and shell titles no longer overwrite an explicit Conduit session name. An unnamed shell can still follow its terminal title.
- Renaming a Claude Code or Codex session in Conduit renames its conversation too. Using `/rename` in Claude Code or in the main Codex thread updates the Conduit session name. Relaunch resumes that same conversation.
- If an agent supports resume and its saved conversation cannot be opened, Conduit offers Retry and Start new conversation. Relaunching a session without a saved conversation or resume support starts fresh and shows a notice in the terminal pane.

## [0.72.0] — 2026-11-19

### Changed

- Every local terminal now has a session bar with its session menu, agent permissions, and timed messages. Open a scheduled message from the bar to send it now, cancel it, or change the agent’s auto-resume setting.

## [0.71.0] — 2026-11-19

### Changed

- An agent’s Permissions opens in a side panel over the workspace, with native launch settings, recent activity, and active grants.

### Fixed

- Update notices stay beside the Permissions drawer so its controls remain clickable.
- Permissions in an agent’s right-click menu opens beside the menu on hover and supports keyboard navigation.
- Conduit tools use the file or folder checked by permissions, even if a symbolic link is redirected before the action runs.

## [0.70.5] — 2026-11-19

### Fixed

- On Linux, Update asks for your password again after Conduit restarted itself for an earlier update. Before, a Conduit started by the updater couldn't show the password prompt, so installing the next update failed until you quit and reopened it by hand.

## [0.70.4] — 2026-11-19

### Fixed

- Settings › About fits the window again: a long line in the recent log scrolls inside the log box instead of pushing the page's right side out of view.
- In the light Aero theme, the full-screen Settings page is solid, so the workspace behind it no longer shows through.
- Dropdowns and buttons in the MCP side panel no longer touch: "Check a request", the exception editor and the role editor's launch modes keep each label next to its control, with even spacing between them.
- Agent names in MCP › Agents no longer break letter by letter when the side panel is open.
- Settings › Skills has room above its intro text and between its install buttons.

## [0.70.3] — 2026-11-19

### Fixed

- Scrolling the role or agent side panel in MCP settings scrolls only the panel; the list beside it and the panel's title and buttons stay in place.
- Right-clicking an agent and choosing Permissions now opens a submenu to switch its role, reset its changes or customize it, and lands on that agent's side panel in MCP › Agents instead of a pop-up in the middle of the window.
- The side panel's buttons stay pinned at its bottom, and notifications sit above them instead of covering them.
- Below 1100 px wide the side panel is solid and shadowed, so the list no longer shows through it.

## [0.70.2] — 2026-11-19

### Fixed

- Requests waiting for your answer are fully saved when Conduit quits, even if a save was already in progress.

## [0.70.1] — 2026-11-19

### Fixed

- On Windows, plan edits retry the save when another process briefly holds the destination file open.

## [0.70.0] — 2026-11-18

### Changed
- Settings is now a full-screen page with a Back button instead of a pop-up.
- MCP and Permissions are now one section, MCP, with Settings, Roles, Agents, Grants and Activity tabs.
- Roles show at a glance what each allows and open in a side panel; built-in roles are read-only and can be duplicated.
- The Agents tab lists each agent with its role and how many changes it has; an agent's role is staged and applied only after Review.
- Permissions Activity now lives in MCP › Activity instead of opening as an editor tab.

### Fixed
- Pasting an image into a terminal works on Windows again: when the clipboard holds only an image, your paste key goes to the program in the terminal (for example Claude Code or Codex), which reads the image itself. Text pastes as before. The terminal's Paste menu shows a hint when the clipboard holds only an image.

## [0.69.1] — 2026-11-18

### Fixed

- If Conduit can’t install a Linux .deb update, it opens the package in your system installer and gives you a terminal command as a fallback. Conduit stays open and won’t retry the failed update when you quit.

## [0.69.0] — 2026-11-18

### Changed
- When an agent opens a session through Conduit, it now learns whether that session actually started or is stuck at a prompt (such as trusting a folder or approving a tool). If a helper stays stuck, Conduit tells the agent that opened it once, so stuck helpers no longer sit forgotten.
- A session opened with a name keeps that name on its tab, even when the agent inside changes its terminal title. Renaming it in Conduit still works.

## [0.68.4] — 2026-11-18

### Changed
- Settings → Permissions → Assignments is easier to read: each row shows its profile and how many exceptions it has, instead of the full list, with Edit and Reset buttons on the row. Reset still shows you the change before it saves. Sessions are in their own collapsible group.

## [0.68.3] — 2026-11-18

### Changed
- Agent rows in the sidebar no longer show a permission profile label (such as "Lead +6"). Open a session's permissions from its row menu → Permissions….

## [0.68.2] — 2026-11-18

First published build of the 0.68 permissions release. The 0.68.0 and 0.68.1 tags were never published: their release checks caught end-to-end tests that needed updating and the fix below.

### Added
- Permission assignments can opt in to a profile’s supported Claude Code and Codex launch flags. The session records the flags Conduit prepared for its current launch.
- Review a session’s effective permissions from its menu or permission badge. Settings → Permissions gives you profiles, assignments, grants, and a link to the Activity feed.
- Review permission requests and grants in Needs You, edit rules for your own linked machines, and see the recorded reason for a decision in Permissions Activity.
- Open the exact Activity entry from a session’s refusal badge or notification.

### Fixed
- After the background service restarts, the app waits until it has reconnected and proven itself before sending permission edits, grants or Activity queries, instead of sending them early and getting "auth required".
- Codex scheduling recovers after a rollout file is replaced when the original path still reports the same thread ID. The retired launch’s linked mode remains unavailable.
- A pending remote permission edit clears when a replacement connection confirms the same rules were saved.
- Remote permission edits and conflict choices confirm saved intent, reject stale rules, and show saving failures without losing pending changes.
- Queued agent input, screen reads, and file batches recheck current permissions before writing, submitting, opening another file, or returning captured screen data.
- Running agent actions recheck permissions between targets and after waiting for the app, and report when earlier UI work may already have completed.
- Permission answer receipts stay separate for each connected controller, even when their answer IDs match.
- Agent actions now recheck current permissions and session context after preparation and before using your approval.
- Remote permission answers now report saving failures before accepting consent. Requests withdraw if new rules deny them.
- Permission restrictions stay active if saving fails and retry saving after storage recovers. A notice shows saving problems and lets you retry manually.

## [0.68.1] — 2026-11-18 (not published)

- Tagged but never published. Its changes ship in 0.68.2.

## [0.68.0] — 2026-11-18 (not published)

- Tagged but never published. Its changes ship in 0.68.2.

## [0.67.0] — 2026-11-16

### Security
- A connected machine must now prove it holds its own identity key when the SSH link starts, so a machine can't pass itself off as another one you've added.
- The Background service now only takes commands from this app and from Conduit's own tools: each start writes a fresh secret that only your user account can read. Other accounts on the same computer, and on Windows other computers on the network, can no longer drive it. If the app ever can't prove itself, it stops retrying after a few tries and says so, instead of looking connected.

### Changed
- If a connection drops or you remove a machine while your agent's action on it is still waiting, that action now stops on the other machine instead of carrying on.
- Groundwork for permission profiles: what each session may do now comes from a profile (Observer, Worker or Lead) with optional exceptions, instead of per-tool overrides. Your existing settings carry over exactly; a session where you'd turned every tool on becomes "Lead +1" and behaves as before. The MCP tool settings and the session's MCP tools dialog work as they did. The screens for profiles arrive in a later release.
- "Always" on an approval card now allows that tool for the session until the session ends, and the permission lapses after 7 days unused.
- If the permissions file can't be read, Conduit uses the last copy that could. If there's none, every session gets the Observer profile until the file is fixed. A session whose custom profile is missing also gets Observer.

### Added
- Conduit keeps an activity log of agents' tool calls for 30 days: who asked, what was decided and why, and how it ended, without message bodies, command output or file contents. Commands and file edits that Claude Code and Codex run on their own are logged too, marked as decided by that CLI. Conduit adds a hook to Claude Code's settings for this. The screen for the log arrives in a later release.
- Groundwork for controlling your other machines over SSH: Conduit can now link to the Background service on another machine through your normal `ssh` login, with no extra port or pairing. The screens and agent tools for this arrive in later releases.
- Conduit can now set itself up on another Linux machine over SSH: it checks what the machine has, installs the same version as yours (verified against pinned checksums), starts the Background service there and links to it. The screens and agent tools for this arrive in later releases.
- Agents can connect to your other machines with `connect_machine`, see them with `list_machines` and stop the connection with `disconnect_machine` (the remote's sessions keep running). Setting Conduit up on a machine for the first time always asks you first, under every profile. When SSH needs you (an unknown host key, a passphrase), the agent is told to ask you instead of hanging.
- On a connected machine, an agent can list its agents, open a session or terminal, read its screen, type into it and close it (`list_agents`/`open_session`/`open_terminal` with `machine`, and `send_input`/`read_screen`/`close_session` with an address like `codex-2@win-box`). The other machine runs it under that agent's name with the Lead profile by default, its own permission rules still apply, and a call cut off by a dropped connection is never run twice.
- Questions and permission asks from agents on a connected machine show up in your Needs-you list here, marked with that machine, and you can answer them without switching machines. When your agent's action on the other machine needs your OK there, it now waits for your answer instead of failing.
- You can edit a connected machine's permission rules from here: pick the machine in Settings, change its rules, and they apply there. If the machine is offline, your edit waits and is sent when it reconnects; if its rules changed in the meantime, you choose whether to keep its rules or apply yours on top. Grants made on that machine show here and can be revoked.
- When your agent opens a session on a connected machine, it can now include the first message for that session.
- Machines in the sidebar (turn on "Show Machines in the sidebar" in Settings until you add one): add a computer from your SSH config or by `user@host`, see whether each one is connected, offline or needs you, and retry, disconnect, rename or remove it. When SSH needs an answer, Connect opens a terminal where you answer it. Removing a machine only forgets it here; its sessions keep running.
- Sessions an agent opens on another machine show under that agent with an "on <machine>" label, and under the machine. Click one to watch its live terminal, type into it and close it. While the connection drops, the pane says it's reconnecting and repaints when it's back.
- Set up agents on a machine (from its menu, the command palette, or right after adding it): choose Full or Light. In Full mode each agent CLI shows whether it's installed, with Install and Log in buttons that open a terminal connected to that machine, and Refresh to check again. In Light mode the machine runs no agent CLIs; you and your lead use terminals and files there.
- Select a session on another machine and the Files tab shows that machine's folders for it. Click a file to open it in a tab, and the tab follows changes made on that machine. Credential and agent-config files (`.ssh`, `.env`, `.claude`, `.git` and similar) are never listed or sent, and nothing outside the session's folders can be read.
- You can edit files on another machine in their tabs and save with Ctrl+S (Cmd+S). If the file changed on that machine since you opened it, the save stops and the tab shows their version next to yours; you choose "Save mine anyway" or take their version. A lead agent can add a folder on that machine to a session there with `attach_folder` and an address like `codex-2@win-box`.
- A lead agent can now ask to attach a folder to a session it opened, not only to its own session; you still approve each one. If you narrowed `attach_folder` in Settings → MCP, your choice stays.
- Permission asks from agents on a connected machine can now be answered here: Allow, Deny, or Always for this target when that machine allows it. Requests from another machine show that machine's name, and say when it's offline (you can answer once it's back).

### Fixed
- On Linux, when a `.deb` update can't be installed because your desktop has no password prompt, Conduit now tells you and shows the `sudo apt install` command to run yourself, instead of failing silently.
- Commits from a git worktree now run the pre-commit checks.

## [0.66.1] — 2026-11-16

### Fixed
- Linked machines now always see each other's sessions after pairing; a rare timing could leave the list empty until something changed.
- A message that was on its way when a link to another machine reconnected is sent again, and still arrives only once.

## [0.66.0] — 2026-11-15

### Added
- Groundwork for using Conduit across your own machines: the Background service can link to the one on another machine you own. Linking takes three words shown on one machine and typed on the other, then a fingerprint you compare on both screens. The screens for this arrive in a later release.
- Once two machines are linked, agents see the sessions on both in `list_sessions` (each with an address like `claude-3@m-1a2b3c4d`), can message them with `send_message`, and can wait on them with `wait_sessions`. A message sent while the other machine is unreachable waits and is delivered once when it's back, never twice. Attachments to another machine are limited to 10 MiB per message.
- On a linked machine you can watch another machine's terminals. Typing into, resizing, opening or closing them ("drive") is off on every link until you turn it on for that link. Agents can never drive another machine's sessions.
- Unlinking ("revoke") on either machine stops the link on both at once.

## [0.65.2] — 2026-11-15

### Fixed
- A session whose folder is a whole drive (like `C:\`) or `/` now shows change markers and diffs for its files.
- Codex no longer asks you to approve each of Conduit's own tool calls; Conduit's approval cards are the only prompt.

## [0.65.1] — 2026-11-15

### Changed
- A request open as a tab is named after it, for example "Review: v0.65.0 changelog", instead of "Request".
- A draft to review shows line numbers, and the lines you changed are marked beside their numbers.

## [0.65.0] — 2026-11-15

### Added
- Agents can ask you a question and get a structured answer with the new `request_input` tool: yes/no, pick from options, a free answer, or review a draft. You can always type your own words as well. If you don't answer while the agent waits, the agent gets your answer later in its inbox, so a slow answer is never a lost one. Agents can also wait again, withdraw or list their requests (`wait_request`, `withdraw_request`, `list_requests`). They are in a new Requests group in the MCP tool settings, on by default.
- An agent can attach a default answer that applies if you haven't answered by a set time (for example "go with Blue/green in 2 h"). Tool approvals never apply themselves.
- A question an agent sends you as a message (kind "question"), a session stuck at its own permission or question prompt while you're looking elsewhere (Claude Code and OpenCode report this), and a usage limit auto-resume can't handle now each become a request you can answer. Each counts once.
- When a request arrives and no Conduit window is focused, you get one OS notification in Conduit's own words (at most one every 10 seconds; held while you're Away unless it's urgent).
- A **Needs you** panel lists everything that needs you, apart from Messages: each request shows as Approve, Answer or Review, says which session asks and why it matters now, and opens in a pop-up (or a tab beside the session when it's long, like a draft to review). Sort, filter (session, lead group, space, type, machine) and choose what cards show from its ⋯ menu; History keeps answered and closed requests for 30 days.
- Answer without opening the agent's terminal: pick an option, write your own words, or both; Send moves on to the next request. Skip means you won't answer.
- The status bar counts what needs you with a countdown while an agent waits, the session's tab bar shows "Waiting on you", and Ctrl+Shift+Y (Cmd+Shift+Y on macOS) opens the request that needs you soonest.
- Set yourself Away from the status bar; when you're back, the panel summarises what happened while you were away.

### Changed
- A tool approval no longer gets denied 5 seconds after you close every Conduit window: it waits until the agent's own time limit, and Conduit's tray counts it. Approvals set to "always" for actions that need no window can even start with no window open; reopen Conduit to answer them.
- The tray's "need you" count now includes open requests and waiting approvals, each counted once.

## [0.64.1] — 2026-11-14

### Fixed
- A "JavaScript error occurred in the main process" box no longer appears, and headless runs no longer crash, when git quits before reading the input Conduit gives it (for example, checking ignored files in a folder that isn't a git repository).

## [0.64.0] — 2026-11-13

### Changed
- Auto-resume after a usage limit is more reliable for Claude Code and Codex. Conduit now learns about the limit and its reset time from the CLI itself (Claude Code's hooks and status line, Codex's session log) instead of only reading the screen. It sends one message a couple of minutes after the reset and checks that the agent really picked up again.
- Auto-resume never types into a session that already carried on: when Claude Code resumes on its own, a new turn starts, or you type into it first, Conduit sends nothing.
- When the session is busy at the reset, Conduit waits for it to go quiet instead of sending into the middle of its work.
- If auto-resume can't help (no reset time, or the agent is still limited after a few tries), the session shows "needs you" with the reason instead of silently doing nothing.
- Auto-resume works with every Conduit window closed.
- Your own Claude Code hooks and status line keep working in sessions Conduit starts.
- Timed and resume messages can now be long and keep their line breaks (up to 16,000 characters; longer ones are refused, never cut). The message box in the timed message dialog is now multi-line: Enter adds a line, Ctrl+Enter (Cmd+Enter on macOS) arms it.

### Fixed
- Codex's "You've hit your usage limit … try again at 3:45 PM" now arms auto-resume, and a reset on another day ("resets Nov 18, 3pm") is no longer read as today.
- A Claude Code limit notice with several lines under it is now found.
- A long timed message no longer arrives cut short or loses its Enter.

## [0.63.0] — 2026-11-12

### Added
- Conduit releases now include Linux builds (a .deb and an AppImage for x64), and installed Linux builds update themselves.

### Fixed
- On Linux, Ctrl+V in a terminal now reaches Claude Code when the clipboard holds an image, so Claude Code can attach it. Text pastes as before.
- Saving a file on Linux and macOS keeps its permissions: a script stays executable, and a read-only file is no longer silently replaced — the save fails with a "read-only" error instead.
- A session in your home folder no longer re-indexes home every time an agent or shell writes a dotfile there (such as `~/.claude.json` or `~/.bash_history`).
- Clicking close again while the quit prompt is up now offers "Close anyway".
- A window that won't close is closed after 5 seconds.
- Background animations pause when Conduit is unfocused, hidden, or idle for a minute, so an idle window no longer uses CPU.
- On Linux, live refresh of a project no longer watches its `node_modules`, build output or git object store, so large repos stay well inside the inotify watch limit. If the limit is still reached, Conduit shows a notice with the fix (raise `fs.inotify.max_user_watches`).
- On Linux and macOS, menus and dialogs say Trash, Reveal in Finder or Show in Files instead of Recycle Bin and Explorer, and the missing-clangd hint shows the install command for your system (`sudo apt install clangd` on Linux, `brew install llvm` on macOS).

## [0.62.0] — 2026-11-09

### Fixed
- Messages now reach Claude and Codex agents while they work, including when only their own subagents are running, instead of waiting for them to go idle.

## [0.61.0] — 2026-11-08

### Added
- The Agents and Spaces panels have a ⋯ menu to sort, group and filter the list (for agents: by status, space or agent type, running only, needs you); your choices are kept between launches.

## [0.60.0] — 2026-11-07

### Added
- When an agent stops on a usage-limit, rate-limit, provider-error or update screen, its session shows it needs you, with the reason.
- Select several agents in the sidebar with Ctrl/Cmd-click or Shift-click, then right-click to close them together; right-click a lead agent to close its sub-agents.

### Fixed
- A settings or session change made just before the background service stops is no longer lost.
- A helper opened with `close_when_done` is reported closed when the window closed it, and still closes when the window has not seen it yet.

## [0.59.0] — 2026-11-07

### Added
- `open_session` opens any agent CLI on your PATH by name, such as `kiro`, not only the agents in your agents.json. It always asks you first, and the approval card shows the full path it will run. Shells and general tools are refused; use `open_terminal` for those.
- `list_agents` lists the agents `open_session` can open, with each one's model, message and notice support.
- An agents.json profile can set `capabilities.model_flag`, so `open_session`'s `model` works with a CLI Conduit has no built-in support for.
- Agents can read a helper's screen and, after you approve, type into it (`read_screen`, `send_input`).
- `close_session` takes a list of sessions, or `children: true` to close every session the agent opened. You approve the whole call once.

### Changed
- Tool errors say what to do next and use one set of codes. `unknown_handle` is now `unknown_session`; `invalid_argument` and `invalid_input` are now `invalid_args`.
- `list_sessions` shows each session's id, opener, folder, whether a message can reach it, and whether it gets typed notices.
- A bad entry in agents.json is skipped with a warning; the other entries still load. Entries whose ids start with `cli:`, `shell:` or `conduit:` are ignored and logged. A file that doesn't parse keeps the agents loaded before it.

### Fixed
- A first `message` no longer makes `open_session` fail. The session opens, and the message id comes back in `message.id`, or the store error does if the message could not be saved.
- `wait_sessions` trims a `timeout_s` longer than the calling agent can wait, and reports it in `clamped_to`. Before, the agent's call timed out with no reply.

## [0.58.0] — 2026-11-07

### Added
- `open_session` takes a `model` to pick the agent's model and a `message` to send the new session its first task.
- `open_session` and `open_terminal` take `close_when_done`: the session closes once its program exits.
- `open_file` takes a list of `paths` to open several files in one call.
- `wait_sessions` lets an agent block until a session finishes a turn, exits, needs you, or messages it, so it doesn't have to poll.

### Changed
- Terminals an agent opens get a handle and stay in `list_sessions` after they exit, so the agent can close them.
- Sending a message to a terminal with no Conduit-connected agent in it now fails instead of queuing a message nothing can read.

### Fixed
- An agent that stays busy learns of new messages on its next Conduit tool call, not only when it goes idle.
- The notification-area icon is Conduit's app icon.
- Clicking the notification-area icon works. Clicks used to wait until Conduit sent its next update.
- A setting you change is no longer occasionally lost when Windows briefly locks the settings file.

## [0.57.0] — 2026-11-06

### Added
- A notification-area icon shows how many agents are running and need you when you leave them running. Use it to open Conduit or stop all agents.
- The taskbar Jump List offers **Stop all agents**.

### Changed
- The quit dialog mentions the notification-area icon when it will be available.
- The notification-area "needs you" count ignores Snooze in the app.
- Agents show their own marks. Aider, Copilot and Goose get a neutral icon instead of Claude's.

### Fixed
- **Sessions come back as stale, not exited, after Conduit stops its agents.** A cold stop could replay the
  stop's own kill and make a session look like its agent had quit.
- **Typing in a plan right before an agent saves it no longer loses your edit.** The editor now notices the edit
  at the keystroke, so the agent's write raises the conflict banner instead of reloading over it.
- **Terminal history is recorded at the terminal's real width.** A size measured before the terminal's
  font loaded could reach the background service, so lines wrapped at the wrong width after a reload.

## [0.56.2] — 2026-11-05

### Added
- **Agents can show you any diff in Review.** A new `open_diff` tool takes a unified diff, inline
  or as a `.diff`/`.patch` file, from git, `git format-patch`, svn, hg or `diff -u`, and opens it
  in Review with real line numbers. Nothing in it is applied, and nothing in a diff view opens a
  file from disk.

### Changed
- **Release notes moved into Settings → About**, as a button next to the update controls. It opens
  the notes in place, with a back button; Escape steps back first.
- **The quit confirmation shows only Quit, Quit and stop all agents, and the close (X) button.**
  The X is the keyboard default, so pressing Enter right away never quits.
- **Agent messages say who they're from:** you, the agent that started the session, a helper it
  started, or another agent. Agents act on you and their lead, and treat other agents' messages
  as information.

### Fixed
- **Claude Code's Ctrl+Enter and other modified keys work again** in Conduit's terminals.
- **A message notice that a freshly started agent draws late is still sent**, and the Enter it
  needs never lands on text you're typing.

## [0.56.1] — 2026-11-04

### Fixed
- **Conduit's background service stays separate from your own Herdr setup.** Your hc settings,
  sessions and installed hc are never used or touched by Conduit's built-in copy.
- **Conduit's background engine shows as `conduit-hc`** in Task Manager and process lists, so it
  is never mistaken for your own `hc`.
- **A board or plan open in Conduit no longer reloads, or shows a "changed outside Conduit"
  notice, when nothing changed** (seen on Macs). Real changes made while a plan was closed now show
  up when you reopen it.

## [0.56.0] — 2026-11-04

### Added
- **Every release's notes are now in Settings → Release notes.** Pick a version on the left to
  read what changed in it. About and the What's-new dialog both link there.

### Fixed
- **Mac builds can start the background service and run agents.** The service's socket path was
  longer than macOS allows, so it never started; it now uses a short private path.
- **Saving or renaming files inside a folder opened through a symlink or junction works**, and
  on a Mac renaming a file to change only its letter case (Foo → foo) no longer reports a name clash.

## [0.55.1] — 2026-11-04

### Added
- **Drag an open file tab onto the terminal to paste its path**, the same as dragging a file from
  the Files explorer.

### Fixed
- **Typing in a terminal no longer does extra work on every key.** A leftover scroll diagnostic
  measured the page and wrote a log line on each keystroke, which made typing stutter on a busy
  machine.
- **Mac builds start their background service again.** Since 0.52.0 a Mac build was missing the
  runtime it needs, so sessions and other actions failed with "background service is not
  connected".

## [0.54.0] — 2026-11-04

### Changed
- **Sessions you aren't looking at no longer watch their folders or run git.** Their branch and
  change count update when the agent finishes a turn. Opening one shows its last state and
  catches up in about a second. Minimized windows count as not looking.

### Fixed
- **Checking for updates in a build that can't update now says so.** It used to show a raw
  "file not found" error.

## [0.53.2] — 2026-11-03

### Fixed
- **Conduit uses much less memory over a long day.**
  - **Code intelligence:** opening a JavaScript file could add over a gigabyte, because the
    JavaScript language service was given every TypeScript file of every project you had opened. It
    now gets only JavaScript files, type declarations and the TypeScript files your open JavaScript
    files import. Projects no session uses any more are dropped from code intelligence, and the total
    is capped.
  - **Closed tabs** now free their content. Before, every image, PDF and file you had opened stayed in
    memory until the window reloaded.
  - **Terminals:** a finished session no longer holds its terminal while you're looking elsewhere. Its
    output and exit line come back when you return, and the agent is not started again.
  - **Background service:** it no longer rebuilds a busy session's saved output on every chunk it
    receives.
  - The app now runs the production build of its UI framework, which no longer records a profiling
    entry for every screen update.
- **A session opened on your home folder (or a whole drive) no longer keeps Conduit busy while
  idle.** Conduit watched everything under it, so constant background writes (AppData, browser
  caches) kept it re-reading the folder and re-checking its health, at up to 40% of a CPU core.
  Such a folder is now watched one level deep; projects and repositories inside it are still
  watched in full. A folder whose watch keeps reporting lost changes is re-checked at most twice a
  minute.

## [0.53.0] — 2026-11-03

### Added
- **See what's new before and after you update.** When an update is ready, the update card has a
  **What's new** link that opens the release notes, with **Relaunch to update** right there. After
  Conduit updates, a one-time **Updated to vX · What's new** notice opens the notes for the version
  you're now on. The notes come from this changelog and ship with the app, so they open offline.
- **Update progress in the status bar.** While an update downloads, the status bar shows
  **Updating · 42%**; once it's ready, **Update ready**. Click it to open the notes or the update
  card.

## [0.52.1] — 2026-11-03

### Changed
- **The right panel has a title band again.** Files, Changes or Messages is named at the top of
  the panel in the same style as the sidebar's Spaces band, and dragging it moves the panel.

## [0.52.0] — 2026-11-03

### Changed
- Selecting an agent restores its remembered editor tabs and split group. Use **Go to** or an
  attention target to jump straight to its Terminal tab.
- **The sidebar is now Spaces and Agents.** Projects are called **Spaces**: pick one at the top to
  filter, or **All**. Below it, agents are grouped by status — Pinned, Needs you, Done, Working,
  Idle, Stopped — with Stopped folded at first. **Done** means an agent finished a run you haven't
  looked at yet; it clears once you focus its terminal. Folds and pins are remembered per window.
- **Sub-agents sit under the agent that opened them.** An agent started by another (through
  Conduit's tools) appears nested beneath it, any number of levels deep, and a sub-agent that
  needs you lifts its parent into Needs you. Close the parent and its sub-agents stay, as roots.
- **Compact agent rows with automatic icons.** Each row is one line: the agent's icon (picked
  from its CLI unless you set one), its name, its age and a status mark you can tell apart without
  colour. Hover or focus shows Pin and Close. Everything else — snooze, approvals, messaging,
  Move to space, rename, icon — is in the row's menu (right-click, or Shift+F10).
- **Files, Changes and Messages are toggles in the top bar.** Click one to open the side panel on
  that view; click the pressed one to close it. The Workspace/Board/Canvas switcher and the
  attention chip are gone from the header; Board, Canvas and Workspace are still in the command
  palette and on their shortcuts. Use the panel's context menu to move it; the extra drag grip
  has been removed.
- **Messages follow your selected Space.** All shows every thread; a Space or No space shows
  threads involving its agents. Use **This agent** to narrow the list to the selected agent.
  The header badge still counts all unread messages, with a tooltip for those outside the view.
- **Chrome controls align vertically** across themes and densities, including sidebar actions,
  panel bars, status items and notification buttons.
- **A status bar under the terminal and editor.** It shows this computer, the active session's
  branch and worktree, how many agents are live, a **need you** button that jumps to the first
  thing waiting on you, and your Command palette shortcut.
- **Updates and approvals float bottom-right.** The update notice left the sidebar: it now sits
  in the bottom-right notification stack, with the download percent while it downloads. Agent
  approval requests dock at the top of the same stack instead of under the top bar.
- **Agents keep running when Conduit quits or updates.** Terminals now run in a background service
  (Conduit's own copy of herdr-core), not in the app. Quit Conduit, let it update, or end it from
  Task Manager, and your agents carry on; the next launch reattaches to them with their screens
  intact. Messaging and Conduit tools set to **On** keep working with no window open; a tool set to
  **Ask** with no window open is denied after 5 seconds, and the denial is recorded in the thread.
  Closing a window or a session still stops its agents. After a reboot nothing is running:
  sessions come back stopped with their scrollback, as before.
- **Quit, or Quit and stop all agents.** The quit dialog now says your agents will keep running.
  **Quit and stop all agents** (in the quit dialog and the command palette) ends them as well.
  Uninstalling Conduit asks first, then stops its agents; an update never stops them.
- **Exited sessions keep their output.** When an agent exits, its pane stays with the last output
  and the exit line instead of being cleared.
- **"Restore sessions" off now only skips sessions that aren't running.** A session with a live
  agent is always kept.
- **Settings are split between the app and the background service.** The service keeps its own
  keys (MCP, tool policies, auto-resume, auto-relaunch, restore sessions, scrollback, cwd tracking)
  in `server-settings.json`. Conduit also keeps writing them to `settings.json`, so an older
  version still reads your current values.
- **OS notifications are unchanged.** They still appear only while Conduit is open.

### Added
- **A banner when the background service has a problem.** It sits under the top bar when the
  service isn't running, has stopped (with the reason), can't run agents or is degraded, and names
  the log file. **Retry** starts it again. If a newer Conduit is already running your agents, the
  banner says so and offers **Stop all agents and continue**. While the service is down the editor
  and UI settings still work; actions that need the service say "Conduit's background service
  isn't running — Retry from the banner."
- **"Reconnecting — input paused".** While the app reconnects to the service, each terminal shows
  this and drops keystrokes; output keeps arriving.
- **Retry launch / Discard for an agent that didn't confirm.** If Conduit loses track of a launch
  before it confirms, the pane says "Conduit couldn't confirm this agent started. It may still come
  up on its own." If it does come up, Conduit picks it up. Otherwise **Retry launch** starts it
  again and **Discard** drops it.

### Fixed
- Review restores its scroll position and note target when reopened or moved between split groups.
- Review keeps measurements for each pane width when moved between split groups.
- An agent finishing a run while its terminal is viewed stays Idle without briefly showing Done.
- File reveals expand ancestor folders even when a Windows target path uses different casing.
- Approval buttons stay in place when the next queued request has a shorter summary.
- A qualifying agent run after its startup prompt settles counts toward Done during the startup grace period.
- File reveals wait for their folder section to mount before expanding the tree.
- **Terminal symbols render in the right font.** Characters like ✔ ❯ ⚠ ⏺ ⎿ ● no longer come out
  in a mismatched fallback font, and a font that finishes loading late no longer leaves a mix of
  fonts on screen. Cascadia Mono and Segoe UI Symbol now back every mono font.
- **Fonts are bundled with Conduit.** Every UI and terminal font ships with the app, so Google
  Fonts is no longer contacted and fonts work offline.

### Known limitations
- **Agents with a shell can reach Conduit's terminal service directly.** Conduit's Off / Ask / On
  policy covers its MCP tools, not the shell: an agent can use `hc` to type into or kill other
  sessions, or `hc kill` the service's supervisor. An `hc run` it starts lands in Conduit's
  session and keeps the service from exiting while idle.
- **The pipe between the app and the service isn't authenticated.** Like the MCP pipe in earlier
  versions, it accepts any process running as you, including a client on another machine that has
  your (or an administrator's) credentials over SMB, and any local user can open it read-only.
- **Background processes a session starts now end with that session.** Before, a detached process
  could outlive the terminal that started it.
- **Launching Conduit from a tool that kills its whole process tree when it closes** (a Windows job
  without breakaway) can take the background service down with it.
- **Downgrading:** before installing v0.51 or older, quit Conduit with **Quit and stop all
  agents**. Those versions can't stop a newer service.
- **Signing:** the bundled third-party binaries (`node.exe`, `hc.exe`) aren't code-signed by
  Conduit yet.

## [0.51.0] — 2026-10-31

### Added
- **Agents can arrange Conduit for you.** Seven new tools: close a session (`close_session`),
  switch your view to a session (`focus_session`), attach a folder to a session
  (`attach_folder`), close tabs (`close_files`), open Review for the working tree, a commit or a
  range (`open_review`), open the commit history at a branch, tag or commit (`open_git_history`),
  and open a web page in a Conduit tab (`open_url`, http and https only — never your browser).
  Each has its own policy; `close_session` and `attach_folder` **Ask** by default. Closing a
  session with unsaved files is refused and closes nothing; closing tabs never prompts — with
  auto-save on, unsaved files are saved first, otherwise they stay open and are reported.

### Changed
- **An agent's opens land in its own session.** `open_file` and the new open tools
  (`open_review`, `open_git_history`, `open_url`) open in the agent's session and never switch
  the session you're looking at. Only `focus_session`, and `open_session` / `open_terminal` with
  **Move** on, switch your view. A Review or History
  opened by the agent in your split pane moves to that agent's session.
  When an agent's open hides the terminal or editor you were typing in, the keyboard moves to
  what it opened (Review, History, the file, or the web tab — never into the page) and a screen
  reader hears who opened what; otherwise focus stays where it was.
- **MCP tool switches are now policies.** Each Conduit tool is **Off**, **Ask** or **On**, with
  conditions where they apply: **When** (while the agent's session is on screen, or always) and
  **Move** (whether it may switch your view). Set them for all CLIs, per CLI (Claude, Codex,
  Cursor, OpenCode, Other) in Settings → **MCP**, and per session from its menu (**MCP tools…**);
  the most specific setting wins.
- **Ask shows a card in the agent's window.** It names the agent, the tool and what it will do,
  and offers **Deny**, **Approve** and **Always for this session**. It never takes focus, so
  typing in a terminal can't answer it; the attention chip counts it and the agent's session
  card shows **Waiting for your approval**. Codex can no longer run a tool Conduit asks about
  without you.
  Its buttons sit right under the title and never move when the next request takes the
  card's place, so a double-click can't land on the app behind it; for a moment after that swap
  they show as disabled.
- **New defaults.** `open_file` is **On** (was off) and `open_session` is **Ask** (was off).
  `open_session`, `open_terminal` and `open_file` act only while the agent's session is on
  screen, unless set to **Always**.
- **Agent tools are rate-limited in two shared budgets.** View tools (`open_file`,
  `close_files`, `open_review`, `open_git_history`, `open_url`, `focus_session`) allow 30 calls a
  minute per agent. Action tools (`open_session`, `open_terminal`, `close_session`,
  `attach_folder`) allow 10 a minute per agent and 20 a minute across all agents.
- **Conduit asks once.** Installing Conduit into Claude Code or Cursor also tells that CLI to
  leave Conduit's tools to Conduit's own policy, so a tool set to **Ask** shows only Conduit's
  card, never a second CLI prompt (Cursor: once it has created `~/.cursor/cli-config.json`).
  Agents launched from Conduit get the same, and a Codex started from Conduit gives you
  170 s to answer the card (was 50 s). Existing installs are updated at the next start; a rule
  you remove later stays removed, and Uninstall leaves the rule in place (it does nothing without
  the server).
- **Your v0.50 switches carry over.** A tool you turned on becomes On · Always; a messaging tool
  you turned off stays off. Going back to v0.50 drops the policies and returns to its defaults,
  and shows an updated Codex install as installed by another Conduit (Install fixes it).

## [0.50.0] — 2026-10-27

### Added
- **Agents you start in any terminal can join messaging.** A new **MCP** tab in Settings installs
  Conduit into Claude Code, Codex, Cursor and OpenCode's own MCP config, with one click per CLI.
  After that, typing `claude`, `codex`, `agent` or `opencode` in any Conduit terminal — a plain
  shell included — connects that agent: it gets a handle, can message other agents and you, and
  its card shows a plug. Install backs the config file up the first time and leaves your other
  servers alone; **Uninstall** removes only Conduit. A server named `conduit` that isn't Conduit's
  is only replaced after you confirm. Project-level entries are listed with **Remove**, and you can
  install for one project. **Uninstall here before removing Conduit.**
- **Conduit tells you when an agent couldn't connect.** When you type an agent CLI that isn't set
  up for Conduit, its card shows an unplug icon and the terminal offers **Install for …**, once,
  with **Don't suggest again**. **Set up Conduit MCP…** is in the command palette and the card
  menu. The Messages tab's empty state offers **Set up agent CLIs** while a CLI you have isn't
  installed.
- **Entries left by a moved Conduit are repaired.** At startup the installed app repoints a
  Conduit entry whose program or script no longer exists; the entry's other settings stay.

### Changed
- **MCP settings moved to their own tab.** Messaging, the tool switches and the agent CLIs are
  under Settings → **MCP**.
- **Cursor's Connect is now Install.** The Cursor row works like the others: Install and
  Uninstall, and an entry another Conduit wrote can be taken over with **Use this Conduit**.
- **In a plain shell, notices are typed only into the agent you started there.** When you type
  `claude` (or another agent CLI) and it connects, notices go to that agent while it runs, prompts
  you type into it included. Once it exits or you suspend it with Ctrl+Z, messages wait in the
  inbox. An app started from that shell (an editor running its own Claude, say) never gets notices
  typed into the shell, nor does an agent you left with Ctrl+C or Ctrl+D before it connected. For
  Claude, a notice also waits until Claude's own input box is on screen.

### Fixed
- **The `conduit` server no longer shows as failed outside Conduit** in Claude Code and OpenCode;
  it connects and lists no tools.
- **Only what the agent writes is clickable.** URLs, file names and commit hashes you type into
  Claude Code's chat box, its suggested prompt, the status lines under it, and your past prompts in
  the conversation (shell `!` commands included) no longer turn into links; the agent's replies stay
  clickable. Sessions started from a Codex agent get the same treatment; in Cursor sessions only the
  input box does.

## [0.49.0] — 2026-10-27

### Added
- **Agents can open sessions, terminals and files — when you let them.** Three new Conduit
  tools: `open_session` starts a session of one of your agents in a folder, `open_terminal` runs
  any command there (the session is named after the command, and Relaunch and Duplicate run it
  again), and `open_file` opens a file in the editor at a line. They are **off by default**. Turn
  each one on for every session in Settings → Agent messaging (Control), or for one session from
  its card menu (**MCP tools…**, where each tool is Inherit, On or Off). Some agents only see a
  newly enabled tool after Relaunch. A new session opens in the caller's window and project and
  takes focus unless the agent asks it not to. Codex sessions run these tools without asking.
  If you downgrade, an older Conduit opens an `open_terminal` session as a plain shell in its
  folder.
- **Give a session its role when you create it.** New session has a **Role brief** section
  (from the agent's `agents.json` `brief`, typed text, or a file). Claude Code, Codex and Cursor
  sessions start with one turn asking them to read it, and only on the first launch. Codex asks
  once to allow reading the file.
- **Cursor sessions can join agent messaging.** Use **Connect Cursor** under Settings → Agent
  messaging to add Conduit to `~/.cursor/mcp.json`, then launch a fresh Cursor session. Connect
  preserves other servers and backs up the original config; **Disconnect** removes only Conduit.
  Cursor asks you to allow each tool the first time it runs. Its editor reads the same config
  and lists Conduit with no tools outside Conduit. Disconnect before uninstalling Conduit.
- **Agents in your sessions can message each other and you.** Claude Code and Codex sessions
  now connect to a small MCP server inside Conduit when they launch, with four tools: list the
  other sessions, send a message (with file attachments from the session's own folders), read the
  inbox and read an attachment. Each session gets a stable name such as `claude-1` that survives a
  restart. A new **Messages** tab beside Changes and Files lists every thread and lets you write to
  any session as `you`, reply and open an attachment; unread and urgent counts show on the tab, on
  each session card and in the "needs you" chip. Claude gets a one-line notice typed into its
  input only when it is idle and nothing is in the way (a grey suggested next prompt or
  placeholder in its input doesn't count as in the way) — never while it is busy, while a
  permission prompt is on screen, or over something you are typing — and its card's tooltip says
  why a notice is held. Codex reads its inbox when asked. You can pause notices per session from
  the card menu, a thread pauses after 20 agent messages until you allow more, and the whole
  feature can be turned off under Settings → Agent messaging.

## [0.48.1] — 2026-10-19

### Fixed
- **Review shows images stored in Git LFS.** In a repo that keeps images in Git LFS, every
  committed side of an image diff said "Could not render image." — Conduit was reading the LFS
  pointer instead of the image. Commit and branch comparisons, single commits, and the HEAD and
  staged sides of your working changes now show the real image whenever it has been pulled to
  this machine. Conduit never downloads to show a diff; an image you haven't pulled still can't
  be shown.

## [0.48.0] — 2026-10-17

### Added
- **Terminal paths link in more shapes, and an ambiguous one asks which repo.** A path an agent
  prints now links in a tool header (`Update(src/index.ts)`), in backticks or a markdown link,
  with a `(42,7)`, `#L42` or `line 42` position, truncated with `…`, wrapped across rows, relative
  with backslashes, as a folder with a trailing `/`, or as a file like `Makefile` or `.env`. A
  relative path is tried against every folder of the session, not just the one the terminal is
  in, and a gitignored file such as `.env` or `dist/app.js` links too. When it exists in several
  repos or worktrees, clicking it opens a picker headed by the path and its match count that names
  each one, with the repo you picked last at the top; a match in the terminal's own folder still opens
  straight away. Right-click a path for Open, Copy path, Copy relative path, Reveal in Explorer and
  **Open as new session**, which fills in the New session dialog with that folder (or the file's
  repo) and the session's project. A file deleted since it was printed says so instead of opening.
- **Hidden-target and printed `file://` links open in Conduit, but only inside the session.** An
  OSC 8 hyperlink (a label whose target is a file, as Claude Code and other CLIs print them) and a
  printed `file:///…` URL now open the file in an editor tab at its `#L42` line, or reveal a
  folder, instead of doing nothing. Conduit opens the target only when it lies inside one of the
  session's own folders, following symlinks and junctions to check; anything else, including a
  network-share or device path, a symlink or junction pointing at one, and every `javascript:`,
  `data:` or hidden `mailto:` link, opens nothing. Right-click
  such a link for the same actions as a path.
- **More path shapes link.** An unquoted absolute path with spaces (`C:/Program Files/app/x.ts`), a
  path cut short at its end (`src/util/a…`, when only a few files match), a path Claude Code
  hard-wrapped across two rows, and a `\\server\share\x.ts` path under a network-share folder of the
  session. When the lines above a path show the agent working in one repo (`cd` into it, or a file
  path inside it), the picker marks that repo's row "working here".
- **Terminal links from the keyboard.** The command palette's **Terminal: Open Detected Link…**
  lists the path links on screen, newest first, each with the repo it resolved in, and opens the one you
  pick; Shift+F10 or the Menu key opens the
  link menu for the link under the cursor, or the terminal's own menu.
- A cwd reported by terminal output that points at a network share outside the session's folders
  is ignored, so printing `\\server\share` no longer freezes the app while Windows tries to reach it.

### Changed
- **Changes stay current across many repos and parallel sessions.** Conduit now re-reads only the
  repos that actually changed, once, and every open session that contains one sees the same result,
  so a workspace with dozens of repos and several agents writing at once stays responsive. Switching
  to a background session shows its changes right away instead of re-reading them. A commit or a
  branch switch made inside a worktree whose main repo lives elsewhere now shows up on its own,
  without clicking anything. Line counts (`+3 −1`) are read only while the Changes tab or Review is
  open; until they arrive, a small placeholder stands in for them, in Review's file list too.
- **Search in a folder of repos skips gitignored files.** When a session's folder isn't a git repo
  itself but holds repos, quick open, find in files and Go to Definition now use each repo's own
  file list (what git tracks, plus new files it doesn't ignore) and the files outside any repo,
  instead of walking the first 20,000 files and ignoring `.gitignore`. Saving a file re-reads only
  its own repo's list. A scope chip under the search box picks **All repos**, just the active repo, or
  **Everything (may be slow)**, which walks the folder the old way, gitignored files included (but
  still not `node_modules`, `dist` or other generated folders). The choice is kept per session until
  Conduit restarts. The scope menu stays inside the search pane, its rows line up, and "This repo"
  shows the repo's name after it, shortened to fit. A search cut short says why: "partial (time
  limit)" or "partial (limit reached)".
- **A repo whose git status can't be read now says so.** The Changes tab shows "Couldn't read git
  status" under that repo with a Retry button, instead of quietly showing no changes. A list that
  is waiting to be refreshed says "Updating…", and how long ago it was last read once that is a
  minute or more.

### Fixed
- **A menu that opens under the mouse no longer picks the row the mouse happens to be on.** Right-
  click near the bottom or right edge and the menu opens on top of the pointer: that row used to be
  highlighted, so Enter or the arrow keys started from it. Now nothing is highlighted until you
  move the mouse, and the arrow keys and Enter in a menu opened from the terminal no longer also
  reach the shell.
- **Typing a filter in the branch or review-source menu and pressing Enter picks the top match.**
  If the list narrowed under a mouse that wasn't moving, the row that slid under it took the
  highlight, so Enter could switch to a different branch than the one at the top. Now the highlight
  stays on the top match until you move the mouse. The repo menu also no longer highlights the row
  under a mouse that hasn't moved.
- **Go to Definition follows your tsconfig in every window.** A second window open on the same
  folder, or a window after a reload, used TypeScript's default settings instead of the project's
  `tsconfig.json` (so `paths` aliases didn't resolve), and could miss files another window had
  already been sent.
- **Quick open's file list keeps up with the disk.** Files created after you first opened quick open
  (Ctrl+P) now show up, and deleted ones disappear, without restarting Conduit. Picking a file that
  was deleted in the meantime says it no longer exists instead of "File could not be read."
- **Deleted files no longer show in quick open or search.** A file deleted from disk but not yet
  staged in git (`git rm` not run) was still listed, and picking it opened an error.
- **A minimized window is up to date when you restore it.** Changes made while a window was
  minimized used to stay missing from its Changes list after restoring it, until something else
  refreshed it.
- **Switching back to a session no longer re-reads all of its repos.** Going from one session to
  another and back used to re-run git for every repo of the first one and flash "as of" notices.
  Now only the repos written to in the meantime are read again.
- **A slow git no longer drops a repo's branch.** When git took too long to answer, the repo lost
  its branch label and stopped noticing commits until something else refreshed it. It now keeps
  what it last knew and tries again on the next change.
- **Removing a worktree no longer freezes every branch label.** After `git worktree remove` on a
  worktree Conduit was showing, branch labels in every repo could stop updating until a restart.
- **A worktree's repo name is no longer cut down to "r…".** In a repo heading, the name now keeps
  its room and the branch label shrinks first, down to its icons. A long name stays on one line
  in a narrow panel instead of pushing the branch label onto a line of its own. The label also stops
  repeating the worktree's name when it is the same as the repo's, whatever the letter case.
- **A git action in a deleted folder says "folder not found".** Staging or switching branch in a
  repo whose folder was removed used to fail with "git exited with code null".
- **The Changes and Review totals no longer show a partial count.** While some repos are still
  counting lines, the header shows only the placeholder instead of a placeholder next to a number
  that leaves those repos out.

## [0.47.2] — 2026-10-11

### Fixed
- **Making a terminal shorter and then taller no longer erases its history.** Shrinking a terminal
  (a smaller window, a taller panel beside it) and growing it back used to wipe out most of the
  output above the prompt — a 40-line run could lose 30 or more lines — and the gap came back the
  same way after a restart. Every line now stays put, live and when the history is restored.
- **Terminals no longer go black after a graphics driver hiccup.** When the GPU process restarted
  (a driver reset, or Windows recovering the display adapter), every terminal in the window kept only
  its cursor until the window was torn out or Conduit restarted. Terminals now switch to plain
  rendering for about a second and come back with their text intact; if resets keep happening, they
  stay on plain rendering for the rest of the window's life. After a second reset close behind the
  first, terminals stay readable on plain rendering and try to get faster rendering back over the next
  few minutes. The Shader background also resumes after a reset instead of staying frozen, and never
  turns the window white; if it can't come back, it switches to the simpler Flow background. Conduit's
  log now records each GPU process restart.
- **The Shader background no longer jumps back to its starting frame.** It restarted whenever the app
  refreshed its state, for example on session activity; it now restarts only when you change its
  settings.
- **Relaunching a session keeps what was on its screen.** The "— session relaunched —" line used to
  land near the top of the old output, writing over it, and the new shell then wiped the last
  screenful of the old session. The old output now stays intact above the marker, including after
  several relaunches in a row, and its last line is no longer cut off when the pane is narrower.
  Relaunching or restarting a session without quitting Conduit now shows its earlier output too,
  instead of an empty terminal.
- **Restored history saved by this version keeps its layout when the terminal size changes.**
  Conduit now records the terminal size for each stretch of saved output, across resizes and
  relaunches, and replays each stretch at that size before fitting it to the pane, including when
  the window reloads or recovers from a crash. History saved by older versions has no recorded size
  and still replays at the pane's current size.
- **What you type stays visible after the window reloads.** After a reload or crash recovery the
  terminal could end up a few rows taller than its pane, with the prompt hidden below the visible
  area until `clear`; the shell could also be told a different size than the terminal showed. The
  terminal now always matches its pane, and the shell always gets the size the terminal really has.
- **Lines with emoji or wide characters no longer drift a row out of place.** The terminal now
  measures emoji the way Windows does (two cells), so programs that redraw the screen line up.

## [0.47.1] — 2026-10-08

### Fixed
- **Resizing a side panel no longer snaps back mid-drag.** Background updates (session activity,
  terminal output, repository changes) re-applied every setting to the page and reset the panel to
  its saved width. Settings now apply only when they change, and only the values that changed. A drag
  that ends unusually — the window loses focus, the button is released outside the window, or the
  panel closes mid-drag — now keeps the width you saw.

0.47.0 was not published; its changes ship in this release.

## [0.47.0] — 2026-10-08 [YANKED]

### Added
- **Python, Rust and C/C++ code navigation.** With basedpyright (`pip install basedpyright`),
  rust-analyzer (`rustup component add rust-analyzer`) or clangd (`winget install LLVM.LLVM`)
  installed, Go to Definition, hover, references and breadcrumbs work like Go and C#, behind
  Workspace Trust. Python type checking and Rust's check-on-save stay off, so a server only spends
  CPU on navigation; clangd indexes the project in the background with two threads (it writes
  `.cache/clangd/`).
- **Many more files are recognised and coloured.** About 100 new names and extensions — Makefile,
  CMakeLists.txt, Gemfile, Rakefile, Jenkinsfile, `.gitignore`, `.env*`, `Dockerfile.*`, `.pyi`,
  `.json5`, `.jsonl`, `.csproj`, `.patch`, `tsconfig*.json` and more — plus Razor, Pug, Handlebars,
  Twig, Objective-C (`.mm`), Bicep, WGSL and other grammars Monaco ships.
- **New grammars for TOML, Groovy/Gradle, diff/patch, Makefile, CMake and ignore files.** TOML no
  longer borrows INI colouring; Gradle and Jenkinsfile strings, `${…}` interpolation and
  multi-line strings colour correctly.
- **Scripts without an extension are recognised by their `#!` line** (python, node, bash, ruby,
  perl, pwsh, deno and more).
- **Install hints show the command as code** instead of literal backticks.

### Changed
- **Language servers are bounded.** At most two heavy servers (rust-analyzer, clangd, csharp-ls)
  and four in total run at once; the least recently used one stops first, and a server sleeps after
  10 minutes with nothing of its language visible. A tab in a background session no longer starts a
  server — showing it, or navigating from it, does. Unsaved edits are restored when a server comes
  back.
- **Files over 2 MB and files that aren't valid UTF-8 are never sent to a language server;** F12 on
  them says why.

### Fixed
- **Typing an unclosed `$(` in a Makefile or CMake file no longer mis-colours the rest of the file.**
- **Log files with long separator lines colour faster** (the worst line went from ~25 ms to under 1 ms).

## [0.46.0] — 2026-10-08

### Added
- **Log files are highlighted.** `.log` files and rotated logs (`app.log.1`, `app.log.2026-10-01`)
  colour severity levels and exception lines, and mute stack frames and timestamps so a warning
  stands out. IDs, IPs, URLs and strings are coloured too. Prose that merely contains "error" stays
  plain.
- **Large logs open at the end.** A log over 2 MB shows its last 2 MB, starting on a whole line,
  read-only, and keeps following the file as it grows.
- **Golden files open as their real language.** `name.json.golden` highlights as JSON (and so on),
  always opens as source, and is never sent to a language server. A golden whose line endings the
  editor would rewrite opens read-only, so its bytes cannot change.
- **C# code navigation.** With `csharp-ls` installed (`dotnet tool install --global csharp-ls`),
  `.cs` files in a folder with a `.sln` or `.csproj` get Go to Definition, hover, references and
  breadcrumbs, behind Workspace Trust. The server stops 60 seconds after the last C# tab closes, and
  `bin/` and `obj/` build output is ignored.
- **Markdown source folds by heading**, as well as by fenced block and region.

### Fixed
- **Opening a huge file no longer reads all of it.** Files over 2 MB used to be read in full and
  then cut to 2 MB; a 640 MB log briefly cost ~645 MB of memory. Reads are now bounded.
- **Saving keeps a UTF-8 BOM.** Files that start with a BOM no longer open as modified or lose the
  BOM when saved.
- **Files that aren't valid UTF-8 open read-only** instead of being silently rewritten with
  replacement characters on save.
- **Trust Current Folder names the right language** when a folder has more than one language server.

## [0.45.6] — 2026-10-01

### Fixed
- **Nested repository Changes views avoid refresh storms.** Git object, log, and lock events
  are filtered at every repository depth. Overlapping project refreshes share one fresh
  follow-up instead of spawning duplicate scans. Meaningful Git and source changes still refresh.
- **Large deletion sets load faster.** Deleted-file line counts use one HEAD diff per repository,
  retaining bounded blob reads for paths Git cannot summarize. Added, staged, and modified files
  keep their existing behavior.

## [0.45.5] — 2026-10-01

### Fixed
- **Background sessions do less supporting work.** Git refreshes batch visible sessions and split
  panes across windows, share HEAD watchers and concurrent root discovery, and defer hidden
  refreshes and indexing until the session returns. Agents, terminal output, and scheduled
  messages continue running.
- **Large Changes views stay bounded.** Deleted-file Git reads share a four-process limit and
  retain line counts instead of whole blobs. Project-tree reads are asynchronous and stop at
  the display budget. File-index and commit-link caches now expire and have size limits.
- **Overlapping saves keep the latest snapshot.** Persistence coalesces bursts and prevents
  older asynchronous writes from overwriting the final quit snapshot.
- **Pathological regular expressions cannot freeze the app.** Regex content searches run in
  bounded workers with cancellation and a deadline.
- **Unused rendering resources are released.** Shader cleanup frees graphics objects, hidden
  panes stop countdown ticks, and terminal link caches and pending requests are bounded.
- **Language-server work ends when its consumer disappears.** Delayed opens from retired
  windows are rejected, initialization has a deadline, and navigation target reads honor
  cancellation and a total text budget. Scheduled deliveries no longer spin while in flight.

## [0.45.2] — 2026-10-01

### Added
- **Unsaved files are never dropped on the way out.** Quitting, closing a window, relaunching for
  an update, and closing or moving a session now ask to save unsaved files: **Save All**,
  **Don't Save** or **Cancel**. A file that changed on disk, failed to save or only partly loaded
  is marked in the list. One dialog replaces the prompts that used to stack, and it also says how
  many running agents the close will stop.
- **Editing a plan diagram changes only the lines you touched.** Relabelling an edge, renaming or
  reshaping a node, connecting, deleting or regrouping now rewrites just the statements involved.
  Comments (`%%`), blank lines, indentation, chains like `a --> b --> c`, edge spellings like
  `-- x -->`, node shapes, `style`/`class` lines and the fence itself (`~~~`, an info string,
  CRLF line endings) stay exactly as the agent wrote them. `linkStyle` indices follow the edges
  they styled, and removing a node drops its `style`/`class`/`click` references. Moving a node
  between subgraphs follows Mermaid's own grouping rules, and a rename updates every place the
  label is written. Cylinder `[( )]` and hexagon `{{ }}` nodes are now editable and drawn as their
  shapes, in every theme. Other bracket shapes are kept as written instead of making the whole
  diagram read-only. Double-clicking an edge label edits it, even right after a rename. After an
  inline rename, focus stays on the node, so Ctrl+Z undoes it. Connecting two nodes that already
  have an identical edge says "That connection already exists"; a second edge with a different
  label or style is now allowed.

### Fixed
- **Large folder trees stay responsive while opening a session.** Repository discovery and
  file indexing now read directories asynchronously, so opening a parent folder containing
  many repositories no longer blocks terminals, clicks, and other host work during the scan.
- **A setting changed just before quitting is kept.** A change made in the last quarter second
  before quitting or closing the window, such as a newly recorded shortcut, could be lost and
  back at its old value on the next launch.
- **Folders opened through a Windows short path (`C:\Users\LONGNA~1\…`) work like any other.**
  Saves, new files, renames and HTML preview were all refused as "outside the workspace",
  and Review showed every changed file in such a folder as entirely new. Conduit now records a
  folder under its full name when you open it. A session restored from before keeps the short
  spelling until you open that folder again.
- **Primary buttons show the keyboard focus ring.** A focused primary button drew only its own
  glow, so Tab and a dialog's initial focus (Save All) left no visible mark. The same held for the
  active tab, checked menu items, toggles and other controls with a glow of their own. In Neon,
  where the ring is drawn inside the control, a filled button or toggle now rings in its text
  colour instead of vanishing into the fill.
- **Neon architecture nodes show their stacked-card edge and selection ring again.**
- **Enter in a confirm dialog activates only the focused button.** It used to run the primary
  action whichever button had focus.
- **Leaving the Terminal with Ctrl+Tab or Ctrl+PageUp/PageDown always focuses the tab you land
  on.** About one switch in four left focus nowhere, and the next keys were lost.
- **Ctrl+1…9 in the Terminal never reach the shell.** A number past your last tab does nothing;
  Ctrl+3 used to clear the line you were typing.
- **Switching to History or Review from the keyboard shows the focus ring** on the row or view
  that takes your keys.

### Security
- **A previewed HTML page can read only the folder it was opened from.** With several folders
  open, a page from one could, in some folder layouts, read files belonging to another. An HTML
  file that is really a link into a different open folder now previews only from that folder.

## [0.45.0] — 2026-09-29

### Added
- **Split editor.** Ctrl+\ (or "Split Right" on a tab, or the button at the end of the tab strip)
  opens the current tab in a second editor group on the right. Each group has its own tabs and
  active tab. The group you last clicked or typed in is the active one, and opens, Ctrl+W,
  Ctrl+Tab and Ctrl+1…9 act on it. Go to Definition stays in the editor's own group.
  - The same file can be open in both groups. The groups share unsaved edits and the save, and
    each keeps its own scroll and cursor.
  - Move a tab with Ctrl+Alt+Left/Right, "Move to Other Group", or by dragging it to the other
    strip. Drag a tab onto the right edge to split, and Ctrl-drag it to keep a copy in both.
    Web pages move without reloading.
  - Drag the divider, or focus it and use the arrow keys, to resize. The width is remembered.
  - Close the right group from its strip's right-click menu or the palette ("Close Editor Group"
    or "Join Editor Groups"). It also closes when its last tab does.
  - The split and each group's tabs come back after a restart.

### Fixed
- **Switching tabs puts keyboard focus in the tab you land on.** Ctrl+Tab, Ctrl+PageUp/PageDown,
  Ctrl+1…9, a tab click and closing a tab used to leave focus nowhere, so the next keys were lost.
- **Tab-switching keys work from the Terminal.** Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+PageUp/PageDown
  and Ctrl+1…9 now switch tabs instead of being typed into the shell (as in VS Code); Ctrl+W still
  goes to the shell.

### Security
- **Electron updated from 43.3.0 to 43.7.6**, which fixes the high-severity Electron advisories
  published against 43.0.0–43.4.1 (sandbox inheritance for opened windows, cross-origin reads via
  protocol handlers, preload code-cache poisoning, and others).

## [0.44.0] — 2026-09-29

### Added
- **Go to Definition, Go to Implementations and Go to References can be rebound.** They're in
  Settings → Shortcuts under a new "Code navigation" group. A new chord works at once in every
  editor (files, diffs, plan code blocks, peek views), and the old one stops. Chords that would
  type text, or that the editor can't bind, are refused with the reason. The row names anything
  the chord collides with, and the editor's right-click menu shows the chord you picked.
- **Auto save.** Settings → Appearance → Editor & code → Auto save: Off (the default), After delay
  (with a delay from 100 to 60000 ms, 1000 by default), On focus change, or On window change, as in
  VS Code. With auto save on, closing an edited tab saves it instead of asking. Files over 2 MB
  that open partially are never saved automatically.
- **Auto save never overwrites a file that changed on disk.** If an agent or another tool changes
  the file under your unsaved edits, the editor pauses auto save for that file and shows a banner:
  Overwrite keeps your version, Reload from disk takes theirs (for a deleted file: Overwrite or
  Close). The tab shows a warning mark while it waits, even in the background.
- **The Changes and Files lists follow the tab you're on.** The file in the focused tab is
  highlighted in Changes (the staged or unstaged row that tab shows) and in Files, where its
  folders open and it scrolls into view. Neither list takes focus or switches tabs to do it.

### Changed
- **Folder expand/collapse arrows sit on the left in both Files and Changes.** The arrow on each
  Files folder bar moved from the right-hand buttons to the left, where the Changes tab's already
  was. Both tabs now use the same arrow, row height and spacing, and a repo you collapse on
  Changes stays collapsed when you switch tabs and come back.

### Fixed
- **Opening a file from the Files tree highlights it there again.** In a folder opened with a
  lower-case drive letter, no opened file was ever highlighted in the tree.
- **The editor keeps keyboard focus after a save.** Every save used to rebuild the editor, so the
  keys you typed right after Ctrl+S went nowhere.
- **Save All and closing with Save now work for tabs in the background.** An edited tab you had
  switched away from was skipped by Save All, and Save in its close prompt discarded the edits.
- **Saving a file while a save is still running no longer does nothing.** Choosing Save in the
  close prompt during a save left the tab open without a word; it now waits and closes.
- **Renaming an open file in Files no longer orphans its tab.** The tab stayed on the old name,
  and saving it brought the old file back. The tab now follows the rename, keeping your unsaved
  edits, cursor and scroll, and so do tabs inside a renamed or moved folder. The same holds for a
  drag-and-drop move and for undoing or redoing a rename or move. A move that replaces a file you
  have unsaved edits in keeps those edits, paused as "changed on disk" until you choose Overwrite
  or Reload.
- **Saving a file over 2 MB can no longer cut it short.** Only the first 2 MB of such a file is
  loaded, and saving it wrote just that part back over the whole file. The partial view now opens
  read-only, and Ctrl+S, Save All, Save in the close prompt and auto save all refuse to write it.
- **Deleting a file or folder from Files handles its open tabs.** Tabs stayed open on deleted
  files, and a folder delete never touched the tabs inside it. Tabs with no unsaved edits now
  close. A tab with unsaved edits stays open, marked "deleted on disk": nothing (auto save
  included) writes the file back until you choose Overwrite, which recreates it and its folder,
  or Close.
- **A renamed, moved or deleted file stops resolving in code navigation.** Imports of the old
  path kept resolving to the removed file, and Go to Definition opened a tab on it.
- **The large-file notice is no longer covered by the editor's read-only popup.**

## [0.43.0] — 2026-09-26

### Fixed
- **Long names and paths no longer overlap each other or run off the edge.** In the top bar, the
  sidebar, editor breadcrumbs, quick open, the Files, Changes and Search tabs, the New session
  dialog's folders, Review, History, the Board, the plan view and Markdown, long text now ends in
  "…" (or wraps, where it's prose) and gives way in a sensible order: the folder before the file
  name, the extras before the name they belong to. A narrow session card shows its state as a dot.
- **Breadcrumbs fold the outer folders into "…" when the file name runs out of room.** Click it,
  or press Enter on it, to list those folders and browse any of them. They unfold when there's
  room again.
- **Toasts are opaque.** The text behind a notification no longer shows through it.
- **Editor scrollbar thumbs are their real size again.** A settings style had forced every one to
  at least 220px.
- **Completion list labels show in full.** They were cut at about a third of the list's width,
  beside an empty column.
- **Quick open and the command palette highlight the characters you typed.** The highlight never
  showed before.
- **Review's header stats give way in a narrow window** instead of painting under Find and More.
- **Plan comments move under the text in a narrow editor** instead of squeezing it to a few words
  per line.
- **A board ticket value cut at its length limit ends in "…"**, so it no longer reads as the whole
  value.

## [0.42.1] — 2026-09-25

### Fixed
- **Peek References / Implementations is readable again.** In the file list, the expand chevron
  sat on top of the file name and a long path ran into the match count. The chevron is spaced
  now, and the path cuts off with "…" before the count.

## [0.42.0] — 2026-09-25

### Added
- **Drag a file out of Conduit into Explorer, Finder, a browser upload box or a chat.** Drag a
  file from the Files tree, an editor tab, a Changes row or a search result, and drop it where
  files go: you get a copy of the file, and the original stays where it is. One file goes out per
  drag, as in VS Code. From a multi-selection that's the row you grabbed (or the first file in
  it), and a folder can't be dragged out. To get folders or several files out, use **Copy** and
  paste in Explorer or Finder. Changes rows and search results can now also be dropped on the
  terminal to insert the file's path.

## [0.41.1] — 2026-09-25

### Fixed
- Nothing user-facing: the v0.41.0 tag never built (a unit test assumed Windows paths and failed
  the Linux gate), so 0.41.1 is the first published build of everything under 0.41.0 below.

## [0.41.0] — 2026-09-25 [YANKED]

### Added
- **Review covers every repo in the session.** With two or more repos, Review opens on
  **All repos ▾**: each repo's changes sit under their own heading (name, Home/Nested/Attached,
  branch, file count), and the navigator groups its files the same way with a reviewed count per
  repo. Pick a repo in the chip to review only that one, including its commits and comparisons;
  in All repos the source stays on the working tree and says why. **Stage all** stages every repo;
  **Discard**, **Stash** and **Pop** ask you to pick one repo first. The same file path in two
  repos gets its own card, mark and notes, and **Send to agent** groups the notes by repo with
  paths the agent can open. A single-repo session looks exactly as before.
- **A new New session dialog: pick what to launch, which project, and every folder it covers.**
  The **Launch** row shows your three most-used launchers plus **Shell**; `claude`, `codex`,
  `cursor-agent`, `gemini`, `aider` and `opencode` are found on your PATH on their own, and
  **More ▾** lists the rest with where each came from. **+ Custom command…** saves any command
  line as a launcher you can pick again (and remove from More). A project chip puts the session
  in a project, or none, and can create one when you start. **Folders** lists the home folder
  and any attached ones with their branch; **Make home** swaps them, and **+ Add folder…** offers
  recent folders or **Browse…**. **Launches as** shows the exact command that will run, including
  one `--add-dir` per attached folder for claude.
- **Start is blocked, with the reason, when a folder can't be passed safely.** A `.cmd`/`.bat`
  install of claude can't take a folder whose name contains `& | < > ^ % ! "`; the dialog says
  which folder and character, and suggests renaming it or using the `.exe` install. A home folder
  that no longer exists disables Start the same way.
- If an `agents.json` entry runs one of the detected CLIs, it replaces the detected pill, and
  sessions saved with the detected one launch it.
- **The Files tab shows every folder in the session.** The home folder comes first, then each
  attached folder, each with its own bar (tagged Home or Attached) and tree. A bar's `···` menu
  can **Make home**, reveal or copy the folder's path, or **Remove from session** (with Undo;
  refused while a file in it has unsaved changes). **+ Add folder…** attaches another one.
- **A folder that disappears from disk shows a Not found box** with **Locate…** (pick where it
  went; it is swapped in place) and **Remove**. It turns back into its tree when the folder
  returns.
- **Drop a folder from Explorer onto the Files tab to attach it.** A folder from outside the
  session opens a menu with **Attach to session** (the default), **Copy into <folder>/** and
  **Cancel**. Dropping files still copies them, as before.
- **The sessions rail groups by project.** Each project gets a header (in your project order, or
  by name when you sort), with sessions outside any project under **Standalone** at the bottom.
  Empty projects still show, so you can rename or delete them. Hover a header for its **+**,
  which opens New session on that project. Right-click it (or press Shift+F10 on it) for
  **New session in project**, **Open board**, **Rename…** and **Delete project…**. Deleting a
  project keeps its sessions running; they become standalone, and folders and their
  `.conduit/` data aren't touched. Drag a header to reorder projects.
- **Move a session to another project without restarting it.** The card menu has **Move to
  project…**, a small filterable list with **+ New project…**; dropping a card on another
  group's header does the same. The filter now also matches project names and every attached
  folder's name.
- **A running claude hears about folder changes.** Attach a folder to a session whose claude is
  already running and a strip above its terminal says **claude can't see <folder> yet**.
  **Run /add-dir** puts `/add-dir <path>` in claude's input for you, one folder per click, and
  you press Enter in claude to add it; the strip clears a folder only once claude says it added it
  (it waits while claude is busy),
  **Restart claude** starts it again with every folder (after a confirm, since the conversation
  ends), and **×** hides it until the next change. Removing a folder claude can still read says
  so until it restarts. Shells and other agents never show the strip.
- **A session whose home folder is gone says "Can't start" and never starts somewhere else.**
  Its card reads **Can't start** with no relaunch button, and the centre shows **Home folder not
  found** with the path, **Locate…** to point it at the folder's new place, and **Use <folder>
  as home** when an attached folder is still there. Once the folder is back or located, the
  usual **Relaunch** returns; nothing starts on its own. A session whose agent command isn't
  installed also reads **Can't start**, and the centre names the command it couldn't find, with
  **Relaunch** to try again.
- **Board cards list every linked session (click to jump) and start another with the same
  project and folders.** Each row shows the session's name and agent, with a hollow dot once it
  has stopped; **+ Start session** opens New session already set to the card's last session's
  project and folders, linked to the card. This replaces the single Running/Exited badge. Cards
  also show a tracker ticket (key, source, status) when one is written to the board file.
- **Copy in the Files tree now reaches Windows Explorer.** Copy (menu or Ctrl+C) still copies
  inside Conduit as before, and also puts the files on the Windows clipboard, so Paste in Explorer
  creates real copies, non-ASCII names included. If they can't be put there (a file was moved away,
  or sits outside the session's folders) a toast says which one and why. Cut is unchanged.

### Changed
- **A simpler session card.** Each card is its own bordered tile: the icon, the name with the
  agent right under it, and a status pill (Busy, Idle, Review, Needs you, Stale) on the right,
  with a close × on hover. The selected card is outlined in the accent colour. The age label, the busy bar and the
  Review file count are gone; Go to / Snooze, the timed-message chip and Relaunch stay. The
  card's second line now defaults to the agent: if yours was on Live output (the old default),
  it switches once, and you can pick Live again in Settings → Session card, whose preview is now
  the real card.
- The card menu's **Copy path** is now **Copy home path**.
- **Git moves out of the terminal tab row and into the Changes tab, one section per repo.** A
  session that spans several folders lists every repo it found (Home, Nested, Attached), each
  with its own Staged / Changes lists and a branch chip. Stage, unstage, discard, hunk actions and
  diffs act on the repo the row belongs to. The header has one **Review** button, and its `···`
  switches between **All repos** and **Active repo** (also in Settings → Changes view). Stage all /
  Unstage all span every repo; Discard, Stash and Pop work one repo at a time, from a repo
  header's right-click menu or the Active repo view. Discard all names the repo it will wipe and
  warns that untracked files are deleted too.
- **A repo's branch chip opens View history and the branch switcher for that repo.** History
  shows one repo at a time, and the repo chip in its header switches between them.
- Opening New session from a project, the board ("Start session for this card") or the Explorer
  ("Open as new session") fills in the project and folders that fit where you came from.
- Attached folders now show up in recent folders too.
- **Search in files and quick open cover every folder in the session.** With more than one
  folder, search results are grouped by folder ("5 results in 3 files · 2 folders") and each
  quick-open file row carries its folder's name. Go to definition works inside attached folders,
  and TypeScript settings come from the home folder's tsconfig.
- **The Files tab no longer follows `cd` in the terminal.** It always shows the session's
  folders; Open as new session on a folder says which project the new session will join.

### Removed
- The **Show git indicator** and **Multi-repo picker** settings. Repo detection always runs; if
  you had turned the picker off, the Changes tab starts in the Active repo view.
- The dialog's **Terminal** dropdown and recent-folders list; both now live in the Launch row and
  **+ Add folder…**.

### Fixed
- **Picking a file in Review's navigator stays on that file.** As the cards around it loaded,
  the selection used to slide to the file above, or on to the next repo's first file, and the
  next `j` started from there.
- **Clicking a review note's gutter glyph lands Review on that note** and announces it. Review
  sometimes opened at the top instead.
- Ctrl+X / Ctrl+C / Ctrl+V in the Files tree work with Caps Lock on.
- **Escape in Review's source picker closes only the picker.** It used to close the whole Review
  tab along with it; a second Escape now does that. Likewise, Escape in History's repo picker no
  longer also closes the commit details.
- Dropping a file on an empty part of the window no longer replaces Conduit with that file.
  The drop is refused (no-drop cursor), and the app window only ever loads its own page.
- Review's **Discard all changes** no longer deletes your review notes, and **Stage all** /
  **Unstage all** no longer stage or unstage them. They act on exactly the files Review lists,
  which never includes its own `.conduit/review-notes.json`, and the Discard confirm counts those
  files, so it no longer said "3 changes" over a list of 2. The Changes tab still acts on
  everything it lists.
- Files with accented, CJK or other non-ASCII names (`café.txt`, `日本.txt`) now work in Changes
  and Review. Stage, Unstage and Discard used to fail on them with a git "did not match" error,
  and one such file made Review's **Stage all**, **Unstage all** and **Discard all** fail for
  every file. Their line counts show up now too, and so do they in quick open and search, and the
  Explorer dims them when git ignores them.
- **Unstage all** and **Discard all** now handle both sides of a staged rename. Unstaging used to
  leave the old name's deletion staged, and discarding left the new file behind. Discard all also
  removes a newly added file you had staged instead of failing on it.
- **Discard all** stops at the first step that fails and says so, instead of carrying on. When
  another git program was busy with the repo (a shell prompt, an editor), the unstage step could
  fail silently, and Discard all then deleted a staged rename's file from disk while the rename
  stayed staged. Nothing is deleted now unless the unstage worked.
- A staged rename's badge in Changes, Review and the Explorer reads **R** instead of **M**.
- Stage, Unstage and Discard on a file whose name has `[ ]`, `*` or `?` in it act on that one file
  only. Staging `n[1].txt` used to stage `n1.txt` as well.
- Review's **Stage all** and **Unstage all** need git 2.25 or newer. An older git now says so
  instead of showing git's usage text.
- The Sessions and Changes **···** menus, the Review **···** menu and Settings dropdowns now line
  up with their button's right edge. They used to stop 12–16 px short in Aero. A menu wider than
  the room beside its button is held 8 px inside the window instead, so Neon's Sessions **···**
  menu still reaches past its button, by 38 px rather than 58.
- A dropdown or menu no longer closes as soon as it opens because of a scroll that finished just
  before it opened, such as a Settings select scrolled into view to be clicked.
- Context menus and popovers now open above toasts. A toast in the corner used to cover a
  menu opened next to it and take its clicks until it faded.
- An `agents.json` entry whose command is a bare name, such as `claude` or `aider`, failed to
  start on Windows with "File not found". It now launches whatever that name finds on your PATH,
  and **Launches as** shows that exact file. If the command can't be found, the dialog says
  `Can't resolve …` and Start stays disabled.
- Commands are no longer looked up in relative PATH entries such as `.` or `bin`, which point
  into whatever folder Conduit was started from. A custom command given as a relative path is
  refused; enter an absolute path instead.
- If `launchers.json` can't be read at startup, Conduit leaves the file alone instead of replacing
  your custom launchers with an empty list.
- Long launcher names in **More ▾** no longer get cut off in the Neon theme.

## [0.40.0] — 2026-09-23

### Added
- **Interactive plan documents: a plan your agent writes is a document you can edit.** A Markdown
  file at `.conduit/plans/<slug>.md` opens as live prose, with `ts` fences as real editors that
  underline type errors and `mermaid` flowcharts as a diagram you drag, connect, rename and group.
  Everything you change is written straight back as Markdown — the agent reads the same file you
  do — and a **Source** toggle shows the raw text whenever you want it.
- **Comment on a block, then send the lot back.** Hover a block for the **+** in the margin, or
  press `c`, and the comment lands beside the plan in `.conduit/plans/<slug>.comments.json`,
  anchored to that block and following it as the plan moves. **Send to agent** pastes the blocks
  you changed and the comments you left into the session's terminal — you press Enter — and the
  bar goes quiet until there's something new to send.
- **The plan tells you what the agent touched.** When the agent rewrites the file, a toast offers
  to open it, the blocks it changed are marked in the margin, and **Next change** walks you
  through them. If you were mid-edit when it wrote, Conduit pauses saving and asks whether to keep
  yours or load theirs instead of choosing for you. The bundled **Conduit Interactive Plan** skill
  teaches an agent where the file lives, the diagram syntax it can round-trip, and to read your
  comments every turn.

- **Middle-click opens a file or link in a new background tab.** Explorer rows, search
  results, quick open and Recent, Changes rows (keeping their Index / Working Tree side),
  Review cards, breadcrumbs, Markdown links, terminal links, History and the in-app web view
  all open what a click would, as a pinned tab, without leaving the one you're on. A file
  that's already open gets a brief highlight instead of a duplicate. Middle-click on a tab
  still closes it, now also when the tab strip overflows. Inside a web page only a real
  middle-click opens an in-app tab; Ctrl+click still goes to the system browser.
- **Go code intelligence.** With `gopls` installed, Go files get Go to Definition, Type
  Definition, Implementations and Find References (with peek), hover docs and breadcrumbs,
  and Go jumps are Back/Forward stops like TypeScript's. Conduit runs `gopls` itself, one per
  module, stops it a minute after the last Go tab closes, and never leaves it running after
  quit. Without `gopls`, the first Go to Definition tells you how to install it.
- **Workspace Trust, as in VS Code.** A language server runs tools from the project (`gopls`
  runs `go list`), so the first time one would start in a folder Conduit asks whether you
  trust its authors: Trust, Trust Parent Folder, or Don't Trust. An untrusted folder stays in
  Restricted Mode — editing works, Go navigation says why it's off and offers to trust.
  Trusted folders are remembered outside the project; **Manage Workspace Trust** in the
  palette lists them and removes one, which stops its servers.
- **Go module files are recognised.** `go.mod` and `go.work` open with their own syntax
  colouring (in the editor and in diffs), and all four module files, `go.sum` and
  `go.work.sum` included, get the Go icon in the Explorer. Go to Definition on a file type
  without navigation now names the language ("isn't available for Go files") instead of
  saying navigation is JS/TS only.

### Fixed
- **Back and Forward walk where you went in code, not which window was on screen.** Go to
  Definition, references, Ctrl+click, breadcrumbs, search hits, Go to Line and any jump of
  more than 10 lines are stops, each restored at its line; switching sessions or the Terminal
  tab no longer is. Back from the Terminal or the Board returns to where you were, a press
  never lands on what's already showing, and fast repeated presses land exactly. A closed
  file reopens at its line; a deleted one is skipped. Works from the top-bar buttons,
  Alt+Left/Right, mouse thumb buttons and the palette.
- **Staged and unstaged changes open as separate diffs.** Clicking a file under **Staged**
  opens `name (Index)` with only what's staged; under **Changes** it opens
  `name (Working Tree)` with only what isn't. Before, both showed everything since the last
  commit. Both tabs can be open at once, refresh as you stage, unstage or edit, and survive
  a restart. A side with nothing left to show says so instead of closing.
- **An idle project no longer re-checks git about three times a second.** Conduit's own
  `git status` was rewriting the index, which woke the file watcher, which ran `git status`
  again. Git now runs without optional locks, so an idle repo stays quiet.
- **Links that open a new window work inside the in-app web view.** A `target=_blank` link
  (or a button that opens a window) did nothing; a real click now opens it as a new web tab
  in front. Only a real click or Enter counts: a page opening windows by script opens
  nothing, and one click opens at most one tab. Ctrl+click still goes to your browser, once.
- **The editor's caret and selections stay on the text along long lines.** The editor
  measured its font before JetBrains Mono finished loading and never measured again, so for
  the whole session the caret, selections and click targets drifted right of the text —
  about 100 px by column 160. It now re-measures when the font arrives.
- **A click in the Explorer no longer gets lost when the tree moves.** Scrolling or a file
  appearing between pressing and releasing the button re-created every visible row, so the
  click landed on nothing. Rows now keep their identity as the tree scrolls.
- **A search that runs out of time says so.** Find in files on a large, never-read checkout
  can hit its time limit before reading most files; it now shows "Search stopped early"
  instead of claiming nothing matches.
- **A diff that fails to load says so** (with Retry), in a diff tab and in Review, instead of
  an error dialog over a card stuck on loading.

### Changed
- **macOS gets native traffic lights instead of custom window buttons.** The left
  side of the top bar now holds the lights plus the back and forward buttons. The
  right side holds the attention chip, the Workspace/Board/Canvas tabs, and the
  logo. The old minimize, maximize, and close buttons no longer show on Mac.
  Windows and Linux keep today's layout.
- **The supported Node version is now declared.** Conduit needs Node 22 (22.22.2 or
  later), 24 (24.15 or later) or 26+. `.tool-versions` pins it for asdf and mise, and
  `npm install` now warns on an older Node instead of failing without naming the cause.

## [0.39.0] — 2026-09-18

### Added
- **HTML files can be read, not just edited.** Opening an `.html` or `.htm` file now shows the
  rendered page — its own stylesheets, images and scripts working, relative paths and all — with
  a **View source** toggle to flip to the code editor and back, the same way Markdown works.
  `Mod+Shift+H` toggles it, the Explorer's right-click menu offers **Open preview** and
  **Open source**, and the command palette has **Toggle rendered view** and **Reload preview**.
  When an agent rewrites the file on disk, the page reloads and keeps your scroll position.
  Whether `.html` files open rendered or as source is a setting (Settings → Editor → *HTML files
  open as*); rendered is the default.
- **A previewed page cannot reach the network without you saying so.** If a page tries to pull a
  script, stylesheet or font from the internet, the request is blocked and a bar names the host
  with an **Allow** button — the same block-then-offer gate rendered Markdown already uses for
  remote images. A page can only read files inside the workspace folder it lives in: it cannot
  read another open project, and it cannot open an external link on its own.

- **`Ctrl/Cmd+Shift+F` searches what you selected.** Select something in the editor or in a
  rendered Markdown file, press it, and global search opens holding that text, selected so
  typing replaces it — the way VS Code and Cursor do it. Search also handles **multi-line**
  queries now: select three lines and it finds those three lines together, instead of finding
  nothing. (Two surfaces don't seed yet — a selection in the terminal or in Review — because
  both of those swallow the key today; the rest of the plumbing is ready for them.)

### Fixed
- **The "View rendered" button in a Markdown file's source view was unclickable.** The code
  editor's minimap sits at the same stacking level as the viewer's floating controls, and on a tie
  the editor wins — so the button was there, and clicking it did nothing, wherever the minimap
  overlapped it. It works now.

## [0.38.0] — 2026-09-08

### Changed
- **Review has one header and one action bar.** The source picker, the All/Staged/Unstaged
  scope, the diffstat and reviewed progress, find, and an overflow menu all now live in the
  Review view's own header; Stage all, Send to agent, and Discard all changes sit in a bar
  under the diffs. Nothing Review-specific is left in the tab row any more — the git band there
  is just branch, history, and Review. (Find's Search all files button had also quietly lost its
  styling along the way; it's fixed too.)
- **The Changes panel is Review's file list.** While Review is open, the Changes tab lists the
  files being reviewed — the working tree, a commit, or a comparison — with reviewed checkboxes,
  a filter, and click-to-jump. Opening Review opens a collapsed panel to show it; closing Review
  puts the panel back the way it was. The file list that used to live inside Review itself is
  gone — there's only one now.
- **Compare two refs from the source picker.** A Compare refs… row at the end of the picker
  replaces the git band's separate Compare button.
- **"Accept all" is now "Stage all"** — same action, matching the word the Changes panel already
  used for it.
- **Review's header fits the smallest window.** Below about 480px of header width the
  All/Staged/Unstaged segment and the diffstat step aside and the scope moves into the header's
  … menu as three checkable rows; the source label keeps a readable floor and truncates instead
  of vanishing; the bottom bar keeps Stage all whole and shows Send to agent as an icon. The bar's
  own … menu now opens above the bar instead of over it.
- **The timed-message unit pickers and the architecture Kind picker use Conduit's own dropdown**
  instead of the operating system's, so they match the theme like every other menu.

### Fixed
- **Popups and dialogs are never clipped by the pane that opened them.** The Explorer's
  name-collision prompt used to appear squeezed inside the Explorer rail with its buttons cut off;
  the ref list in Compare refs was cut at the dialog's edge on Neon; the architecture inspector's
  type picker was clipped by the inspector's scrollbar; the Mermaid expand view covered only the
  document pane; Review's discard confirmations dimmed only the document; and editor hover and
  completion popups were cut at the editor's edge. Every one of them now floats above the whole
  window.
- **A confirmation opened from a dialog appears above it and owns Escape.** Cancelling a draft in
  Timed messages used to open its "Discard this message?" confirm underneath the dialog — and the
  same Escape that opened it closed it again. Dialogs now stack in the order they opened, Escape
  closes only the topmost one, and opening a dialog closes any menu left open beneath it.
- **Recording a keyboard shortcut in Settings: Escape cancels the recording** rather than closing
  Settings.
- **Opening a file side-by-side from Review no longer flips every diff to side-by-side.** The
  per-card button now opens just that one diff in side-by-side mode; a diff tab's own toggle is
  still what changes its default, and each diff tab remembers its own mode instead of inheriting
  whichever one was opened first.

## [0.37.0] — 2026-09-03

### Fixed
- **Clicking a link in the terminal opens it, with no scare dialog.** Links that a CLI emits as a
  labelled hyperlink (the OSC 8 kind — what Claude Code prints) went down xterm's own default
  path, which asked "Do you want to navigate to …? WARNING: This link could potentially be
  dangerous" and then, on OK, failed to open anything at all. Conduit's own link handling only
  covered links it detected as plain text. Both kinds now open in your real browser through the
  same scheme-checked path, with no dialog.
- **The git history and Review buttons stay put when you open a file.** The git band — branch,
  commit history, Review changes, Compare — used to vanish the moment any ordinary document tab
  became active, so opening a file removed the only way to reach Review or History and gave no
  hint that switching back to the terminal would bring them back. Those actions belong to the
  repo, not to the document, so the band now rides every surface in a session that has one.
- **Dollar amounts in markdown are no longer swallowed as math.** A pair of `$` in a document was
  read as LaTeX, so "Published CA$170,000 to $250,000" lost both dollar signs and re-rendered the
  text between them in a serif math italic. Currency, `$PATH` and template literals now stay as
  written; genuine math still renders when written with `$$…$$`.
- **A timed message due while its session's terminal was still settling could spin the app.**
  Right after a session's PTY starts, timed messages hold off briefly rather than typing into a
  shell that hasn't printed its prompt yet. If a schedule was already due when that window opened,
  the timer re-armed itself immediately instead of waiting out the window — a busy loop on the
  main process for the rest of it. Fixed; also confirmed arming still works correctly with several
  sessions each running their own schedule, with the window minimized, and on a session that isn't
  the active tab.
- **The timed-messages dialog no longer scrolls, and Neon's cut corner sits where it should.**
  Switching the "When" trigger (In / At / Every) used to change the card's height enough that it
  started scrolling internally past a point — one dialog, several different heights depending
  which trigger was open. On Neon that also broke the chamfered corner, which draws itself at the
  surface's own bottom-right: on a scrolling element that was the bottom of the *content*, not the
  visible card, so the cut read as inset and unfinished. The dialog is sized to content now, like
  every other dialog in the app.

### Added
- **Command palette search finds commands by more than their exact title.** Entries can carry
  hidden keyword aliases, so typing "interval", "schedule", or "timer" now finds "Send timed
  message…" even though none of those words appear in it. A direct title match always ranks above
  a keyword-only match.

## [0.36.2] — 2026-08-31

### Fixed
- **The editor's find bar looks like the rest of Conduit.** It was the editor library's own
  chrome: a grey field with a stock-blue edge, a close button sitting above the row it belongs to,
  and an expand chevron drawn as a full-height bar. Now it is the same raised surface, hairline
  and 22px icon buttons as the terminal's find bar, everything centred on one row, and clicking
  into the field lights up the *whole* field at its border the way every other search box in the
  app does. "No results" turns the app's red, the field's text is legible on the light theme, and
  the widget stops sliding in when your system asks for reduced motion.

## [0.36.1] — 2026-08-31

### Changed
- **Changed lines in Review are easier to see, especially on Neon.** Every added and removed row
  now carries a coloured bar down its leading edge in the same green/red the editor's gutter uses,
  and its `+`/`−` marker takes that colour too instead of the old neutral grey. Neon's row tint
  was also the faintest of the three themes — a deleted row was a 7% step off an unchanged one —
  and is now level with Aero and Aero Dark. Word-level highlights inside a changed line follow the
  theme as well, so Neon no longer shows a warm brick box inside a magenta row.
- **The editor's scroll map actually finds your changes.** Two edits far apart in a long file used
  to blank the map entirely — anything more than 500 lines between the first and last change and
  every mark vanished. That limit is now 4x larger and matches Review's, so an import at the top
  and a function at the bottom both show up. The marks themselves are half again as wide, the
  minimap echoes each one as a band rather than a hairline, and error marks keep their own lane.
- **A brand-new file no longer paints the map solid.** An untracked file has nothing to compare
  against, so it keeps its gutter bars — every line really is new — and leaves the scroll map and
  minimap empty instead of drawing one unbroken stripe you cannot navigate.
- **The editor's change markers follow the "ignore whitespace" setting** that Review already had,
  so a pure re-indent stops lighting up the whole file in both places at once.
- **The side-by-side diff shows its changes properly.** Changed lines are washed strongly enough to
  read at a glance now that they carry the signal alone, the changed words inside them are picked
  out, and the strip down the right edge uses the same green and red as everywhere else instead of
  a barely-visible tint derived from the wash. A changed line and the changed word inside it are
  also the same colour now — on the light theme they were two visibly different reds.

### Fixed
- **Review Changes keeps your place.** Leaving the Review tab for a file, a terminal or
  anything else and coming back no longer drops you somewhere else in the list. It comes back
  exactly as you left it: the same scroll position on the same file, the cards you collapsed still
  collapsed, the unchanged runs you expanded still expanded, plus your file filter, your search and
  the hunk your keyboard cursor was on. Switching the review to a different commit or comparison
  still starts fresh, and closing the tab still forgets it.
- **Jumping to the next change says why when it cannot.** Opening a folder that is not a git repo,
  a file git cannot read, or one too large to compare used to leave the map silently empty and
  indistinguishable from "nothing changed here". It now says which of those it is.

## [0.36.0] — 2026-08-29

### Added
- **Send a message to a session on a timer.** Open the command bar and run **Send timed
  message…** (it is also on a session's right-click menu): type what to send, choose **In** a
  few minutes, **At** a time of day, or **Every** so often for a set number of repeats, and arm
  it. Conduit types it into that session and presses Enter for you. While something is armed the
  terminal carries a small chip saying what is coming and when — click it to change or cancel —
  and when nothing is armed there is no chip at all.
- **It survives a restart, and it waits for you.** An armed message is remembered across quitting
  the app. Nothing is ever typed into a session that isn't running, and Conduit will not start one
  behind your back: a message whose moment passed while the session was down says **Waiting** on
  the session card and in the sidebar, and sends once — marked late — as soon as you open that
  session again. A message that has been waiting far too long is skipped and offers you a Renew
  instead of surprising you with old instructions.
- **Automatic resume after a usage limit.** When a session's own output says it hit a usage limit
  and names a reset time, Conduit arms a **Continue** for a minute after the reset and tells you so
  with an Undo. The chip labels it **Auto** and cancels in one click, and only what the session is
  showing right now counts — a limit message scrolling past inside a `git log` is not a match. In
  Settings › General you can switch this to ask first, or turn it off.

## [0.35.0] — 2026-08-28

### Added
- **Start a session in any folder, straight from the Explorer.** Right-click a folder and pick
  **Open as new session**: the New Session dialog opens with that folder already set as the
  working directory, so all that is left is picking the agent. Useful for a package in a monorepo
  or a subproject you want an agent scoped to. It is a folder action, and it needs the selection to
  come down to a single folder — a session has one working directory — so it is greyed out on a
  wider selection. Reachable from the keyboard through the usual context-menu key.
- **The editor now shows what changed.** Open any file with uncommitted work and the gutter
  marks it: a solid bar on added lines, a dashed bar where a line was rewritten, and a small
  triangle where lines were removed — with matching marks on the scroll map and in the minimap,
  so you can see at a glance where an agent has been in a file you haven't scrolled through yet.
  The marks are live: they follow your typing, they follow a commit or a branch switch, and a
  brand-new file reads as added end to end. `Alt+F5` and `Shift+Alt+F5` walk the changes (both
  rebindable in Settings › Shortcuts), and hovering a mark says what it is. Everything is
  measured against HEAD, the same baseline the Review tab uses, so the two can't disagree.
- **The minimap is on by default**, without character rendering — it is where the change marks
  for the parts of a file you can't see actually live. Settings › Appearance › Editor & code has
  a switch for it, and one for the change markers themselves.
- **Review has a keyboard.** With the Review tab focused, `j` and `k` walk change to change across
  the whole changeset, `J` and `K` jump file to file, `m` marks the file you are on as reviewed,
  `o` (or Enter) opens the current change in the editor, and `e` / `Shift+E` expand or collapse
  every file at once. A ring marks where you are, and `?` prints the list without you having to
  remember any of it. Escape closes the list, then Review, as it always did.
- **Reviewed marks survive a restart.** Ticking a file used to last until you closed the tab; now
  it is remembered per repository and per changeset, and it comes back when you reopen Review —
  including in a second window, which updates as you tick. It is deliberately kept outside your
  project, so marking a file read never shows up as a change in the tree you are reviewing. If the
  file changes again after you marked it, the mark clears itself: it was a receipt for the version
  you actually read.
- **Collapse all / Expand all**, in the Review header, with the file you were on kept in view.
- **Review source quick-picks.** The source picker now offers **Last commit**, **Unpushed** (what
  is not on your upstream branch yet) and **Since branch point** (everything since this branch left
  the default branch) above the commit list. Rows that don't apply to the repository — no upstream,
  no default branch, nothing to compare — are simply not shown.
- **Ignore whitespace**, a toggle in the Review header, so a re-indent stops burying the two lines
  that actually changed. Off by default, and remembered.
- **Review one side at a time.** A **Scope** switch beside the Review source picker splits the
  working tree into **All**, **Staged** and **Unstaged**. Staged compares HEAD to the index,
  Unstaged compares the index to your files on disk, and All is the whole diff Review has always
  shown. A file you have half-staged shows up in all three, each time with only that side's
  changes, so it is finally possible to read what you are about to commit without the rest of your
  edits mixed in. A conflicted file says so instead — a conflict has no staged version to compare
  against, so it is one to read under All. The Staged and Changes headers in the Changes panel
  each grew a Review button that opens Review already on that side. Arrow keys move between the
  three; every new Review starts on All.
- **Stage, unstage or throw away one change at a time.** Every hunk in the Review tab now carries
  its own Stage and Discard — so a review that used to mean "take the whole file or none of it"
  can go change by change. Under the Staged scope the pair becomes Unstage on its own: those
  hunks are already staged, and discarding them is a job for the Unstaged side. The same buttons
  live in the editor: click a change marker in the gutter and a panel opens in place showing the
  lines that were removed, with Stage · Discard and arrows to walk to the next one (also on the
  editor's right-click menu, as "Peek change"). `s` and `d` do it from the keyboard while Review
  has focus, and Discard always asks first.
- Hunk actions bow out where they cannot be honest about what they would do: on a conflicted
  file, on a file you have half-staged while reading the All scope, and while Ignore whitespace
  is on — each says which, on hover.
- The patch is built from git's own diff of the file, not from what's on screen, so files with
  Windows line endings or no newline at the end come through exactly right — and if the file has
  changed since the diff you're looking at was loaded, the operation is refused and the card
  reloads rather than applying half of it.
- **Search the diff.** `/` or `Ctrl+F` with Review focused opens a find bar over the changed
  lines. It searches the diffs themselves rather than what happens to be on screen, so a match
  inside a collapsed file, or on a line past a big file's "Show all" cut-off, still counts — press
  Enter and Review opens whatever it has to open to put that line in front of you. Enter and
  Shift+Enter walk the results, `Aa` switches to matching case, and unchanged lines you have
  hidden in a fold stay out of it. Reviewing a commit or a comparison searches all of it; the
  working tree loads file by file as you scroll, so there the bar says how much it has actually
  seen — "in 12 of 198 files" — and offers **Search all files** to fetch the rest and count again.
- **Filter the file list by name.** A field above the Review file list narrows both the list and
  the cards beside it to the paths you type; Esc clears it.
- **Leave notes on a line, and hand them to the agent.** Hover any line in Review and a `+`
  appears in the gutter — or press `c` on the change you are on. Write what you want changed,
  save with Ctrl/Cmd+Enter, and the note sits under that line as a thread you can edit, resolve
  or delete. Notes are stored in your project, at `.conduit/review-notes.json`, precisely so the
  agent can read them; they come back when you reopen Review, in either window, and an agent that
  edits the file itself shows up live. When the code moves under a note it follows the line it was
  written on; when the line is gone for good the note is listed at the top of the file’s card
  ("lost its place") rather than quietly disappearing. Open files show the same notes as a small
  mark in the editor's gutter — hover for the text, click to jump back to Review.
- **Send to agent.** One button in the Review sidebar pastes every open note into the session’s
  terminal as a single markdown block, grouped by file with the line and the code it was written
  against. It never presses Enter — you read what reached the agent and send it yourself. If that
  session has no terminal, the button offers the same text on the clipboard instead.

### Fixed
- **The file header now stays put while you scroll through a long file** in Review, instead of
  scrolling away and leaving you looking at a diff you can no longer name.
- **"Open file" on a too-large-to-diff file works.** The button has been there, and inert, since
  the notice was written.
- **"Browse…" stays put at the top of the New Session dialog.** It used to be the last row of the
  recent-repositories list, so once you had a few repos it sat below the fold and had to be
  scrolled to every single time you wanted to open a folder that was not already in the list. It is
  now pinned above the list, which scrolls underneath it.

## [0.34.0] — 2026-08-27

### Fixed
- **Go to Definition now reaches into packages (`node_modules`, `@types`, `exports` maps,
  subpaths), monorepo siblings and workspace links, aliases from any tsconfig in the tree, files
  above the project root, and files beyond the index cap — resolving and indexing them on
  demand.** Conduit only ever read the source files under your project root, so everything else
  was a dead end however ordinary it looked: `zod`, `lodash` through its `@types` package,
  `date-fns/format`, a workspace package behind an npm junction, `../shared/thing` one directory
  up, an `@/…` alias declared in `tsconfig.app.json` rather than `tsconfig.json`. Now a lookup
  that misses resolves the specifier the way Node and TypeScript would — from the file doing the
  importing, not from the project root — reads what it finds plus the files that one imports, and
  tries again. A `@tsconfig/*` preset named in `extends` is followed too, so the compiler options
  your project actually declares are the ones the editor uses. A resolved package is remembered
  until the project changes on disk, so the second lookup is free.
- **Go to Definition tells you what actually happened.** It used to decide it had worked by
  checking whether the cursor moved — and the cursor did move, to the `import` line of the file
  you were already in, any time the thing you asked about lived somewhere Conduit hadn't indexed
  (a package, a monorepo sibling, a file above the project root). It looked like a definition. It
  wasn't one. Now every navigation ends in something you can act on, at the cursor: what it can't
  reach and why ("Can't navigate into 'zod' — it isn't indexed"), that there is genuinely nothing
  there, or how far the project index has got if it is still building. Monaco's "No definition
  found for 'zod'" is gone — that was never true; the definition exists, Conduit just hadn't read
  it. And peeking several results, or peeking references from a symbol you are already standing
  on, no longer raises a stray "still indexing" toast.
- **Go to Definition reaches more of your project.** Conduit used to skip every directory whose
  name began with a dot, which quietly took `.storybook`, `.config`, `.github/scripts` and
  `.vscode` out of the index along with the tool-state folders it was actually aiming at — so a
  declaration in any of them was unreachable. It also stopped noticing your project the moment it
  finished reading it: a file created afterwards, by you or by an agent, stayed invisible until
  you reopened the window. Both are fixed — the exclusion list is now specific, and new files are
  picked up as they appear. And a source file over 2 MB is now skipped and counted rather than
  read halfway: the language service used to be handed the first 2 MB and would confidently deny
  every symbol past the cut. When a lookup misses, the message says what the index left out
  ("1 file over 2 MB skipped").

## [0.33.0] — 2026-08-21

### Fixed
- **"Needs you" stops pinging for sessions with nothing to show.** A background session used to
  raise the badge — and the taskbar flash and the desktop notification — any time its output
  paused for a second and a half. A one-line `echo`, a shell printing its startup banner, an agent
  pausing mid-turn to run a tool: all of it looked like "finished, come look". Worse, a tool that
  repaints its status line kept re-raising it forever, and the moment you glanced at the session it
  started over. Now a session only asks for you when it has actually done something — a run of real
  length or size that then went quiet, or a terminal bell, which is what agents ring when they want
  an answer. It asks once and then waits: nothing re-raises it until you have looked. A session you
  can see never asks at all, including one sitting in a split pane or open in another window, and
  neither does one that just started or one whose process has exited.

## [0.32.0] — 2026-08-20

### Fixed
- **Relaunching a session no longer leaves the terminal spitting `35;57;21M` at your prompt.**
  If the session had been running a full-screen tool that turned on mouse tracking and was killed
  before it could turn it off, restoring that session's history switched mouse tracking back on —
  against the fresh shell underneath it. Every mouse movement over the terminal then typed a
  garbled mouse report at the prompt. Restored history now stops carrying that state over.
- **A crashed window comes back on its own instead of going black.** If Conduit's window process
  died — a big enough diff could run it out of memory — the window went black and stayed that
  way, even though every session and every shell behind it was still running. The only way out
  was quitting the whole app, which killed them all. The window now reloads itself and reconnects
  to the sessions that were already there: your scrollback comes back and you can keep typing in
  the same shell. If it keeps crashing, Conduit stops retrying rather than looping.
- **Opening a huge commit in Review no longer freezes or crashes the app.** Reviewing a big
  commit — a monorepo merge, anything touching a large lockfile or generated file — used to
  sit on "Loading commit changes…" and then take the window down with it, because Conduit
  line-matched every file in the commit up front just to print the `+N −N` counts. Those
  counts now come straight from git, and a file whose two versions are too different to line
  up is shown as a whole-file replacement with a note saying so, instead of being matched
  line by line. A commit that can't be read at all now says so and offers a Retry, rather
  than loading forever.

## [0.31.1] — 2026-08-17

### Fixed
- **Tooltips and hover buttons no longer fight your cursor.** Hovering the X on the code
  editor's find bar (Ctrl+F) popped a "Close (Escape)" label directly on top of the button it
  describes, so the pointer landed on the label instead of the X — and moving onto the label made
  it flicker. Labels like that no longer take the pointer at all.
- **Invisible buttons can no longer be clicked.** Row and card actions fade in on hover, but they
  were still clickable while completely invisible — including two destructive ones: *discard* on a
  changed-file row, and *kill* on a session card. Clicking empty space near the right edge of a
  resting row could trigger them. The same was true of the board card actions, the image viewer's
  controls, the heading link in rendered Markdown, the architecture canvas's remove-port button,
  and the unsaved-changes dot on a tab (where a click beside the X silently saved instead).

## [0.31.0] — 2026-08-17

### Added
- **Select several files in the Explorer from the keyboard.** Until now multi-select was
  mouse-only, so the actions that work on a selection — including everything in the right-click
  menu — were out of reach without a mouse. `Ctrl+A` selects everything in view, `Shift` with the
  arrow keys or Home/End extends the selection a row at a time (press again to grow, reverse to
  shrink), `Ctrl` with the arrows moves between rows **without** disturbing what's selected, and
  `Ctrl+Space` adds or removes the row you're on. Selecting all announces the new count for screen
  readers.

## [0.30.0] — 2026-08-17

### Fixed
- **Right-clicking a multi-selection now acts on all of it.** Selecting several files in the
  Explorer and right-clicking one of them deleted a single file — the one under the pointer —
  and the same was true of Copy path. Delete, Open, Cut, Copy, Copy path and Copy relative path
  now apply to everything selected, and Delete says how many it will take ("Delete 3 items").
  Deleting several files asks once, lists what is going, and opens on Cancel; anything that
  can't reach the Recycle Bin is reported together instead of one dialog at a time. Actions that
  can only mean one file — Rename, Open with, Reveal in Explorer, the New/Paste items — are
  greyed out while more than one row is selected, so the scope is visible before you click. The
  Delete key follows the same rule.
- **Same fix on the architecture canvas.** Deleting with several components selected removed
  only the right-clicked one, and one undo now brings the whole group back. Right-clicking a
  component that wasn't part of the selection used to leave the old selection lit up on screen
  while the menu acted on something else; it now collapses onto the component you clicked.
- **Ctrl+click selects more than one component on the architecture canvas.** It never did —
  the click was registered but the extra selection was discarded on the next repaint, so
  rubber-band dragging was the only way to select a group.

## [0.29.3] — 2026-08-12

### Fixed
- **No more flash of the wrong theme at launch.** The window opened on the default look — Aero
  Dark's colours, fonts and panel widths — and only switched to your own theme a moment after
  the app had drawn itself. Your settings now reach the window before its first frame, so it
  starts on the theme you chose.

## [0.29.2] — 2026-08-10

### Fixed
- **Shells on macOS and Linux load your profile again.** Sessions started the shell without
  making it a login/interactive one, so `.zshrc`, `.bash_profile` and anything they set up —
  aliases, PATH, version managers — were skipped. Shells that reject those flags (`dash`,
  `ash`, plain `sh`) are detected and launched without them. Thanks to
  [@Coteh](https://github.com/Coteh) for the fix.
- **Buttons in a dialog that overlaps the top bar respond again.** A dialog's close button —
  and anything else under the top bar's footprint — was being treated as part of the window's
  drag handle, so the pointer moved the window instead of pressing the button. It looked like
  only part of the button worked, and it was worse on Aero and Aero Dark, whose top bar is an
  inset card that reaches further down the window than Neon's. Dialogs, menus and the command
  palette now take the click.

## [0.29.1] — 2026-08-10

### Fixed
- **Images and diagrams open at the right size, without the flash.** Anything bigger than the
  pane used to appear at full size for a moment and then visibly shrink into place. It is now
  sized before it is drawn and fades in, and dragging a zoomed image follows the cursor
  instead of lagging behind it.
- **The diagram zoom viewer actually zooms.** Zoom in raised the percentage but left the
  diagram the same size, and a small diagram opened as a stamp in the middle of a full-screen
  window. It now fills the window on open and every step visibly enlarges it.
- **Wide diagrams stay readable.** A diagram much wider than the column was squeezed to fit —
  the widest ones down to a few pixels tall. They now hold a legible size and scroll sideways,
  very tall ones no longer push the surrounding text off screen, and the button that opens the
  full-screen viewer stays visible on any diagram that needed either.
- **PDFs open fitted, and one after another.** A PDF opens scaled to the width of the pane —
  measured off its widest page, not just the first — and re-fits when the pane resizes instead
  of quietly keeping the old scale. Opening a second PDF while one is already open no longer
  reports the new file as corrupt. Ctrl+wheel zooms, as in any other reader.

## [0.29.0] — 2026-08-07

### Added
- **The full Go to… menu, and it crosses files.** Right-click a symbol for **Go to
  Definition** (F12), **Go to Type Definition**, **Go to Implementations** (Ctrl+F12), **Go to
  References** (Shift+F12), **Peek Definition** (Alt+F12) and **Find All References**
  (Shift+Alt+F12) — with the accelerators shown on the rows, and the peek and reference
  widgets themed to match the rest of the app.

### Fixed
- **Go to Definition on an import now actually resolves.** The project index was built from a
  walk that stopped after 4,000 files of any kind — README files, images, fixtures — before it
  had reached deep source directories, so definitions living there could never be found. It is
  now built from the same gitignore-aware file list the rest of the app uses, with no such cap.
- **"Resolving definition…" can no longer hang forever.** Every navigation has a deadline; if
  it passes, you get told, with a retry, instead of a message that sits there. And when a
  lookup comes up empty only because the project is still being indexed, it says so rather
  than claiming there's no definition.
- **No more flash of unstyled text when opening a file.** Syntax colours are ready before the
  editor is, so a file is coloured from its first frame instead of arriving grey and repainting.
- **Opening a file is no longer slowed down by indexing.** Indexing starts when a project is
  opened rather than when you open your first code file, it leads with the file you're looking
  at and everything it imports, and it no longer builds an in-memory editor document for every
  file in the project.
- **Path aliases resolve.** Projects using `baseUrl`/`paths` in `tsconfig.json` (`@/components/…`)
  can navigate through those imports; the project's own compiler options are honoured.

## [0.28.1] — 2026-08-07

### Fixed
- **Links to files now work in rendered Markdown.** A link written as
  `[src](file:///c:/app/thing.js)` — the form agents and "copy as link" produce — did nothing
  when clicked. So did a plain absolute path like `[src](C:/app/thing.js)`; only links
  relative to the document ever worked. Both are now opened in Conduit like any other file.
- **Frontmatter renders as a proper card again.** A document starting with a `---` block —
  every agent skill file — ran its keys and values together into one unstyled line
  (`namemy-skilldescriptionUse when…`). Keys and values are laid out as labelled rows.

## [0.28.0] — 2026-08-07

### Changed
- **Conduit now runs on a newer foundation:** Electron 43, React 19, the terminal engine's
  version 6 and TypeScript 7, along with the rest of the libraries. Nothing should look or
  behave differently — this is groundwork, and it is called out only because that much of the
  runtime moving at once is worth knowing about if something does seem off.

### Security
- **Dependency upgrade.** Fixes a high-severity advisory in the PDF renderer (arbitrary code
  execution when opening a malicious PDF) and four moderate ones in the diagram renderer
  (script injection, prototype pollution and two denial-of-service paths). Electron and the
  remaining libraries moved to their latest compatible releases.

### Fixed
- **The Explorer no longer flickers while an agent works.** Git-ignored files and folders
  would briefly snap from dimmed to full brightness and back, several times a second, as
  files changed on disk. Each refresh asks git which entries are ignored, and under load that
  question sometimes took longer than its two-second budget — a timed-out answer looks exactly
  like "nothing here is ignored", so the whole folder lit up until the next refresh. Conduit
  now tells a real answer apart from a failed one and keeps the last known result when git
  doesn't reply in time, and it reuses a recent answer instead of re-asking on every keystroke
  of output, so it asks far less often in the first place.

## [0.27.2] — 2026-08-06

### Fixed
- **Four more corners now square off in Neon.** The web view's address bar, the architecture
  canvas's group boxes, its type picker and the Mermaid zoom control all asked for a corner
  step that was never defined, so they silently fell back to a fixed radius and stayed rounded
  in Neon while everything around them squared off. Same defect the "Jump to latest" button
  had, found by sweeping the stylesheet for undefined design tokens.

## [0.27.1] — 2026-08-06

### Fixed
- **The "Jump to latest" button follows the theme.** It was drawn as a literal round-cornered
  pill with a fixed dark shadow, so it stayed round in Neon — where every other control squares
  off and takes a cut corner — and carried a heavy black shadow on the light theme. It now reads
  its shape and elevation from the theme like everything else, and takes Neon's chamfer.
- **The button now appears when you scroll an idle terminal.** It watched only the terminal's
  own scroll event, which does not fire for the mouse wheel — so on a terminal that had stopped
  producing output, scrolling up offered no way back at all.

## [0.27.0] — 2026-08-06

### Fixed
- **Scrolling up to read a working agent no longer strands you.** Scroll back through Claude
  Code's output while it is still generating and the bottom would run away from you: every
  wheel notch down lost ground rather than gaining it, until you were pinned against the top
  of the buffer. Only a keystroke got you back — which also typed into the agent's prompt.
  The cause was the scrollback ring filling up. Once full, the terminal holds the text you are
  reading still by sliding the viewport up as old lines are dropped, so the gap to the bottom
  grew at the speed the agent was writing, and no wheel can outrun that. Scrolling off the
  bottom now shows a **Jump to latest** button that returns you to the newest output and
  resumes following, and the ring holds ten times as much history before it starts dropping.

## [0.26.3] — 2026-08-04

### Fixed
- **The repository picker matches the branch picker beside it.** Open a folder holding more
  than one repository or worktree and the tab row shows two dropdowns. The branch one filled
  the row; the repository one shrank to fit its text, sitting about half the height in the
  middle of the band. They now share the row's height, baseline, corner radius and border, so
  the pair reads as one fixture.

## [0.26.2] — 2026-08-04

### Fixed
- **Neon: the cut corner is the same line as the rest of the border.** It was drawn two pixels
  thick against a one-pixel border, and sat a few pixels inside the cut rather than on it — so
  it read as a separate bar floating over the corner instead of the outline continuing round
  it. The corner now takes its weight from the border it continues and lands on the cut edge.

## [0.26.1] — 2026-08-02

### Fixed
- **Neon: a chamfered button's cut corner matches its own border.** The Relaunch button, the
  confirm and cancel buttons in dialogs, the selected repository row and the danger buttons
  all drew four coloured sides and a grey corner. The corner now takes its colour from the
  element's border directly instead of being coloured separately, so it can no longer fall
  out of step — this is the same defect that was fixed on session cards in 0.25.1, returning
  on every surface whose state set a border colour of its own.

## [0.26.0] — 2026-08-02

One vocabulary for what every control looks like at rest, hovered, pressed, selected and
disabled — applied across the whole app — plus an icon set that follows the theme.

### Added
- **The search bar tells you where you are.** Session results now carry their real icon and
  their state — Busy, Needs you, Review, Idle — and the session you are already in is marked
  with an accent edge and a "Current" chip. It matters most with the Sessions panel hidden,
  when the search bar is the only way to move between sessions. Every state carries a word,
  not just a colour.
- **A pressed state.** No control in the app had one, so clicking a row felt like nothing had
  happened until the view changed.

### Changed
- **Hover means "the pointer is here" — nothing more.** Six surfaces used to answer hover six
  different ways: the view switcher darkened, the git-band icons lit up in the accent colour,
  the Changes/Files tabs did nothing at all, an unfocused tab only brightened its text, a file
  row filled grey, and a search result went accent. Hover is now one neutral wash everywhere,
  and the accent colour is reserved for what the app is actually doing — what is selected,
  current, or armed.
- **Icons follow the theme.** Aero keeps round ends and soft corners; Neon squares them off,
  and seventeen glyphs are drawn differently there rather than merely sharpened. File and
  session icons sharpen under Neon too.
- **Aero: pill corners** on the search bar, the Workspace/Board/Canvas switch and the editor
  tabs.
- **The collapse-sidebar button is gone.** It could only ever collapse one specific panel, and
  panels can be dragged to either side, so it had no stable meaning. Both panels still toggle
  from the command palette, from a right-click on the top bar or either panel, and with
  Ctrl+B / Ctrl+Shift+E.

### Fixed
- **The chrome bands really do line up now.** The side panels drew their edge with a border
  that took up space, so their contents started one pixel below the editor's tab strip — which
  read as a thicker top border. At Compact the top bar also computed to half a pixel, putting
  everything below it off the pixel grid. Under Neon a panel sitting flush beneath the top bar
  additionally redrew that band's edge, doubling it.
- **Neon: the branch picker no longer paints over the tab strip.** Its chip was a pixel taller
  than the row it sits in, so it covered the divider underneath — while hovering, and at rest.
- **The branch menu looks like the rest of the app.** The picker, its filter field and the menu
  now behave like every other field: an edge that is always drawn and brightens through hover
  to open, rather than a fill that appears from nowhere.
- **The branch you are on is no longer the faintest row in the menu.** It was rendered as
  disabled, so the one row the menu exists to confirm was greyed out. It now reads as selected,
  and remains reachable with a keyboard and a screen reader.
- **Hovering the Changes/Files tabs and search results does something.** Neither had any hover
  treatment at all.
- **A selected file is no longer indistinguishable from a hovered one** — they were the exact
  same fill.
- **Disabled controls look disabled, consistently.** There were eight different treatments in
  the app; there is now one.
- **Focus rings follow the shape they are drawn around**, including on tabs, where a leftover
  rule from when tabs were square slabs had been squaring the ring off.

## [0.25.1] — 2026-08-01

Polish across all three themes, from a review of the 0.25.0 build.

### Added
- **Dropdowns are the app's own.** Every picker in Settings and the new-session dialog used the
  operating system's dropdown, which ignored the theme entirely — square corners under Neon, no
  check mark, its own chevron. They now open the same menu the branch switcher uses: themed,
  keyboard-navigable, matched to the width of the field they belong to.

### Fixed
- **Neon: a card's border is one continuous edge.** Selecting a session showed a border on four
  sides but not across the clipped corner; deselecting showed the corner and nothing else. The
  cut corner and the four sides now take their colour from the same place, so every state draws
  a complete outline.
- **Neon: no more cut corners where there is nothing to cut.** The Settings button at the foot of
  the sessions rail and the bottom of the Files rail sit against the window edge, so clipping
  their corner took a notch out of the window itself.
- **Neon: tabs fill their row.** A tab stopped short of the band it sits in, leaving a sliver
  above and below that read as unfinished.
- **Aero: panel borders no longer vanish at the corners.** The fill inside a rounded panel had
  square corners, so it painted over the border along every curve.
- **The chrome bands line up.** The sessions header, the tab row and the Changes/Files tabs were
  three different heights with two different label sizes. They are one band now, and the top bar
  — which was cramped — is half again as tall.
- **The search bar is centred on the window** rather than in the gap between the switcher and the
  window controls, so it stops shifting as those change width.
- **Hovering the selected view no longer makes its label unreadable** — under Neon the text took
  the same colour as the fill behind it.
- **The Repository link in Settings › About opens the actual repository.** It pointed at a
  misspelled owner and 404'd; it now comes from the same place the updater gets releases.
- **A session card shows one icon, not two.** The card already carries the session's own icon, so
  the state also having one read as clutter — the state's word remains.
- **The close button on a tab sits properly at its edge** instead of stranded short of it.

## [0.25.0] — 2026-08-01

A full visual and UX revamp. The six themes are replaced by three — **Aero**, **Aero Dark** and
**Neon** — on a token system that now carries corner shape and material as well as colour. Your
stored theme is migrated, not reset.

### Added
- **The sessions rail tells you what each agent is doing.** Every card now carries a live line
  under its name — the last thing that session actually printed, whether that is
  `Edit webview/styles.css`, a prompt like `Apply edit to router.ts? (y/n)`, or where a shell was
  left — plus one of five states, each with a word as well as a colour: **Busy** (with an activity
  meter), **Needs you**, **Review**, **Idle** and **Stale**. A session waiting on you offers
  **Go to** and **Snooze** on the card itself; Snooze quiets it for ten minutes without answering
  or killing the prompt. A session whose agent finished and left changes behind reads **Review**,
  with the number of changed files and a click straight into Review changes. The rail header counts
  live sessions, and every project group shows its own count.
- **Review changes is a review surface, not a diff dump.** The Review tab now opens with a
  full-height file list down its left side: one row per changed file with a **reviewed checkbox**,
  its status, name, directory and `+n −m`, and a `3 / 6 reviewed` meter above it so you can see how
  far through a changeset you are. Ticking a file — from the list, or from **Mark reviewed** in its
  card header — steps it back so the files you have not read stand out. Each card also gets
  **Split**, which opens that file as a real side-by-side diff. At the foot of the panel,
  **Accept all** stages every changed file and **Discard** throws the working tree away, behind the
  usual confirmation. Reviewing a commit or a comparison instead shows the commit subject under the
  header and hides the footer — there is nothing in a commit to accept. The marks last as long as
  the tab does.
- **The empty state teaches instead of apologising.** Each panel now explains its own emptiness,
  and the centre offers the three real ways to start as a ranked list — **New session**, **Open a
  shell** and **Reopen last** (which names the folder, agent and how long ago). Each row shows its
  keyboard shortcut, and "Open a shell" and "Reopen last" are new rebindable commands rather than
  labels on nothing. A route only appears when it can actually go somewhere.
- **The board keeps count.** Planning and Building can carry a WIP limit, set in the Pipeline panel
  and stored in `.conduit/pipeline.json`; a column at or over its limit says so. A limit is a
  count, never a block — nothing stops you moving a card. Cards an agent has proposed are flagged,
  and cards a proposal would add appear in place as dashed previews until you accept or reject.
- **The architecture canvas states its budget.** A chip reads `48 / 500 nodes · full detail` and
  doubles as a level-of-detail switch: past a threshold, node cards drop port labels, then
  subtitles, then collapse to title-only chips, so a large graph degrades visibly rather than
  quietly getting slow. Agent-proposed components wear the same dashed treatment as the review
  legend that sits above them.

### Changed
- **One less band between you and your code.** The git branch chip and its history / review /
  compare actions moved into the tab row, and the breadcrumb moved inside the code panel. Two of
  the four stacked chrome bands are gone. Board and Canvas are now reached from a **labelled**
  Workspace / Board / Canvas switcher in the top bar rather than three unlabelled icons, and a
  chip beside it counts the sessions waiting on you — hidden entirely when none are.
- **Aero's panels float; Neon's are flush.** Aero sets the window on a tinted ground with detached
  panels, one soft elevation level and a deeper one under the terminal. Neon collapses the padding
  and gutters to zero, squares every corner, notches the bottom-right of filled surfaces and lays a
  scanline over the shell — all of it on a single `--theatre` dial that can be turned to zero.
- **The Changes rail groups what is staged.** Staged and unstaged sections under one
  `5 changes +12 −79` summary, with `M`/`A`/`D`/`U` status letters. Opening a file from the tree
  now actually highlights it — it silently failed before when the path separators disagreed.
- **Settings › Appearance shows all sixteen controls.** The dialog is taller, the theme picker
  draws each theme as a small window (including Neon's notch), and any setting a theme provides —
  interface font, monospace font, code surface, file icons — says whether it is following the theme
  and offers to hand it back.
- **Three themes instead of six: Aero, Aero Dark and Neon.** Midnight, Slate, Nord and Forest all
  become **Aero Dark**, Paper becomes **Aero**, and High contrast becomes **Aero Dark** — your
  chosen theme is migrated, not reset. Each theme now carries its own corner shape, elevation and
  font pair (Aero on Figtree + IBM Plex Mono, Neon on Chakra Petch + JetBrains Mono); switching
  theme applies its pair unless you have picked a font yourself, in which case your pick sticks.
  The editor, terminal and diff panels keep their ink surface in every theme, and the syntax
  palette now follows the theme instead of being one fixed set.
- **Diffs show both line numbers.** Review rows carry the old and the new line number side by
  side, and each hunk is labelled with its real `@@` range — so a change reads without switching
  to a split view. In Aero, the Review surface and rendered markdown now sit on the light page;
  only the code itself keeps the ink surface.

### Fixed
- **Quitting no longer forgets your sessions.** Closing the app wrote the session list to disk
  correctly and then immediately overwrote it with an empty one, as the terminals it was shutting
  down reported their exits. With "Restore sessions" on, the next launch came back to nothing —
  and a saved two-window layout collapsed into one, because a window with no sessions to restore
  isn't reopened.
- **Your file-icon pack sticks.** Picking an icon pack (or setting one in `settings.json`) could
  be silently reset to the theme's default on the next load. A theme switch still updates the
  icons unless you have chosen a pack yourself.
- **A settings change reaches your other windows.** Saving a setting only reached other windows
  when something unrelated happened to broadcast next — for an idle session, possibly never.
- **Back and forward work while the file tree has focus.** `Alt+←` / `Alt+→` (and anything else
  bound to a modified arrow key) were swallowed by the tree's own arrow-key navigation.
- **Go to definition stops landing in the wrong copy of a file.** Projects containing a git
  worktree or agent scratch tree — anything under a dot-directory — were indexed twice, so a
  definition could open a stale duplicate instead of the file you were working in.

## [0.24.0] — 2026-07-06

### Added
- **Review agent architecture proposals on the canvas — and edit them before applying.** When an
  agent proposes changes, the banner now says **Review changes**: the proposal opens *on the canvas*
  as an editable draft, with added components ringed green and edited ones amber. Tweak anything you
  like (rename, retype ports, move things), then **Apply changes** to save your version, or
  **Discard** to drop it. Nothing is saved until you apply.
- **Auto-layout — agents no longer place your components.** Agents describe the *relationships* and
  *interfaces*; Conduit arranges the nodes with a clean layered (left-to-right dataflow) layout. A
  diagram an agent hands you unpositioned is auto-arranged on open, a new **Tidy** button re-arranges
  the current graph on demand, and your manual drags are kept.
- **Keyboard access to the canvas menus.** Focus a component, wire, or the empty canvas and press
  **Shift+F10** (or the context-menu key) to open its menu, navigate with the arrow keys, and return
  focus where you were on close.

### Fixed
- **Edges no longer disappear when you move a component.** Dragging a node could drop the wires
  attached to it; they now stay put.

## [0.23.0] — 2026-07-06

### Added
- **The architecture view is now a typed, Grasshopper-style node graph** — the surface an agent
  reads to understand your system and write the implementing code.
  - **Named input/output ports.** Add ports to a component with the **+** buttons (they reveal as you
    zoom in or select a card) and **wire port to port** by dragging between pins. Rename a port in
    place by double-clicking it.
  - **Typed ports & reusable interfaces.** Give a port a type — a primitive (`string`, `number`,
    `boolean`, `date`, `json`), a `List<…>`, or a **named interface** you define. Open **Interfaces**
    in the header to author interfaces with typed fields, including **nested and recursive** types
    (e.g. `User { name: string; friends: List<User> }`). Deleting an interface safely clears the
    ports and fields that referenced it and tells you how many.
  - **Complex components you drill into.** Open a component's nested canvas to any depth; the parent's
    ports appear inside as **read-only boundary nodes** so the child knows its contract. **Escape
    steps up** one level (it no longer closes the view), and the breadcrumb jumps between levels.
  - **Grouping & composition.** Multi-select and **Group** components into a named box, **Encapsulate**
    a selection into a new nested component, **Explode** a component back into its parent, and
    **Insert space** (hold **Alt** and drag on empty canvas, or use the pane menu) to open room
    between nodes.
  - **Presentation & editing.** Inline component rename (double-click the title or **F2**), an icon
    picker, a description field, and distinct visuals for empty vs. leaf vs. nested components.
  - **Right-click menus on every surface** — component, port, wire, empty canvas, and group — each in
    a consistent order with the destructive action last.
- **Agents can read and write the diagram** via the bundled **Conduit Architecture** skill and JSON
  schema, which now cover ports, typed interfaces, wiring, and nested components.

## [0.22.0] — 2026-07-06

### Added
- **Install Conduit's agent skills** from **Settings → Skills** (or the command palette →
  "Install Conduit skills…"). Conduit now bundles skills that teach an agent how to read and update
  a project's `.conduit` artifacts — starting with **Conduit Architecture** and **Conduit Plan** —
  and installs any of them into either **this project** (`.claude/skills/`) or your **user profile**
  (`~/.claude/skills/`), so a Claude Code session working in your repo picks them up. Re-installing
  updates in place; the panel shows each skill's version and install status.

## [0.21.3] — 2026-07-03

### Fixed
- **Drag-and-drop into the file explorer now highlights the folder you're actually over**, instead
  of outlining the entire explorer. Hover a folder and just that folder lights up; hover a file and
  its parent folder lights up; drag over the empty area below the files to drop into the project
  root. This also fixes a case where dropping a file onto a subfolder could import it into both that
  folder and the project root.

## [0.21.2] — 2026-07-03

### Changed
- **Keyboard shortcuts no longer hijack the terminal.** When a terminal is focused every key now
  goes to the shell/TUI (e.g. a Claude Code session), so app shortcuts stop stealing keys that the
  program in the terminal needs. **Ctrl+`** is the one exception — it now *toggles* focus in and out
  of the terminal, so you can always get back to the app. When the code editor is focused, the
  editor's own keybindings win and app shortcuts act only as a fallback.
- **The built-in navigation shortcuts are now editable.** Ctrl+Tab, Ctrl+Shift+Tab,
  Ctrl+PageUp/PageDown, Ctrl+`, and Ctrl+1–9 can be rebound in Settings → Shortcuts (Record/Reset),
  like every other shortcut.

## [0.21.1] — 2026-07-03

### Fixed
- **Persisted state no longer looks "wiped" on the first launch after an update.** Your open
  sessions, recent-folders history, session/terminal picker, and theme now appear immediately
  instead of showing empty until you opened a folder. The data was always safe on disk — the new
  window occasionally missed the initial state snapshot from the background process because the
  message bridge delivered that startup backlog only to whichever UI component subscribed first.
  It now delivers it to every subscriber, in order.

## [0.21.0] — 2026-07-02

### Added
- **Review Changes summary.** The Review header now shows a diffstat — **`N files changed · +X −Y`**
  — above the file cards, for the working tree and for any two-ref comparison, so you can see the
  size of a change before scrolling it.
- **Review file navigator.** A toggleable list of the changed files (with each file's kind and
  `+/−`); click one to jump straight to its diff card (it scrolls into view and expands). The
  open/closed state is remembered.

### Changed
- **The app opens on the Files tab by default and remembers your choice.** The right pane no longer
  forces the Changes tab on launch — it restores whichever of Files/Changes you last used.
- **Restoring a session now brings back all its tabs**, not just file tabs — open diffs, commit
  diffs, the Review tab, History, and web tabs reopen too (a restored Review opens on the working
  tree).

### Fixed
- **Switching sessions focuses the terminal.** After clicking another running session you can type
  immediately — focus lands in that session's terminal instead of nowhere.
- **The History commit detail stays open.** Selecting a commit and then visiting another tab and
  returning to History keeps that commit selected with its detail pane open (no need to re-click).
- **Removed a duplicate "Compare…" entry** in the Review git bar — comparing two refs now has a
  single, clear entry point (the Compare button).

## [0.20.0] — 2026-07-02

### Added
- **Git blame in the editor.** Toggle Git Blame to see the author, time, and commit summary for
  the line your cursor is on; click the lens to open that commit in Review.
- **Images in Markdown reports render.** A relative or local image an agent embeds (e.g.
  `![chart](./out/chart.png)`) now shows instead of a broken icon.
- **Word-level diff in Review.** A one-word edit highlights just the changed word on each side,
  not the whole line.
- **Search all of git history.** Find a commit by message, author, or changed content anywhere in
  history — not just the commits currently loaded in the graph.
- **Clickable links in the terminal.** `http(s)` URLs an agent prints (dev-server, PR/issue links)
  open in your browser.
- **Compare images with synced zoom.** In a side-by-side image diff, zooming or panning one side
  moves the other too, so you can line up a change.
- **Rotate PDF pages** — for scanned or landscape documents.
- **More VS Code shortcuts.** The command palette shows each command's shortcut; **Ctrl+PgUp/PgDn**
  switch tabs; **Ctrl+Shift+G** opens git history; **Ctrl+Shift+T** reopens the last closed tab;
  built-in navigation shortcuts are listed in Settings → Shortcuts.
- **Close all stale sessions** in one action, without touching running ones.

### Changed
- **Quick open (Ctrl+P)** now lists every tracked file and respects `.gitignore`, instead of
  stopping at a fixed cap and surfacing apps/desktop/packaging/vendor folders.
- **Find in files** respects `.gitignore` and no longer freezes the app or terminals while it
  searches a large repo.
- **Remote images in Markdown** load on click (a "Load image from …" chip) instead of fetching
  automatically, so agent- or repo-authored docs can't quietly beacon out.
- **The file explorer** stays smooth in very large folders (only the visible rows render).
- Empty Markdown documents and empty Mermaid blocks show a neutral message instead of a blank pane.
- **Light theme (Paper):** syntax-highlighted diffs, status colors, badges, and hover states are
  now legible.

### Fixed
- **Terminal links resolve against the right repo.** In a multi-repo workspace, a path or commit
  printed in the terminal opens the file/commit from that terminal's own repo, not a different
  pinned one. Git blame's "open in Review" is repo-correct too.
- **CRLF files** no longer show every line as changed in Review and the diff viewer (Windows
  autocrlf).
- **Renamed files** show their real diff instead of a whole-file add.
- **Git history** shows a proper error + retry on a transient git failure (instead of looking like
  an empty repo), a background refresh no longer blanks a loaded graph, and "Load more" stays
  available while a search filter is active.
- **Turning off "reopen previous sessions" no longer wipes your saved sessions.**
- **PDF text selection and find highlights** line up with the text, including rotated and justified
  text.

## [0.19.0] — 2026-07-01

### Added
- **Syntax highlighting in Review Changes.** Diff lines are now colored per language — the
  same palette as the editor — so you can actually read what an agent changed. Added and
  removed lines keep their green/red tint and `+`/`-` sign under the token colors; unknown
  file types fall back to plain text.
- **Find in a rendered Markdown file.** Press **Ctrl/Cmd+F** while viewing a Markdown doc to
  search it in place — matches highlight with a running `n/total` count, Enter/Shift+Enter
  cycle through them (and scroll each into view), Esc closes. No need to switch to source.
- **Export a Mermaid diagram.** The diagram zoom viewer now has **Export SVG** and
  **Export PNG** buttons to save a diagram an agent produced.
- **Collapsible Markdown outline.** In a long doc, fold a heading's nested sections in
  the Outline panel to focus on the parts you care about.

### Changed
- **Markdown code blocks** now use the editor's syntax palette instead of a separate theme,
  so code reads consistently whether it's in a file, a diff, or a Markdown fence.

### Fixed
- **Light theme (Paper) legibility.** Bold text in Markdown is no longer invisible white-on-
  white, and the branch-filter and session-rename inputs are no longer dark-on-dark.
- **Terminal links and file search can't hang anymore.** If the app doesn't get a response
  (a session that went away mid-request), a terminal link now resolves to plain text and the
  search spinner clears with a timeout, instead of waiting forever.

## [0.18.0] — 2026-06-30

### Added
- **Compare any two refs from one dialog.** A new **Compare** icon on the git band opens a
  dialog where you pick a **base and a target** — each can be a **local or remote branch, a tag,
  a commit, or a pasted SHA** — and see the diff in Review Changes **without ever checking out a
  branch**. Swap the two sides, and a live preview shows the resulting comparison. Replaces the
  older buried compare builder.
- **Back / Forward with the mouse and keyboard.** Your mouse's side buttons (and **Alt+←/Alt+→**)
  now navigate Back and Forward through the tabs and terminals you've visited, like VS Code.
- **Middle-click to close / open.** Middle-click a tab to close it (you're still prompted about
  unsaved changes); middle-click a file in the Explorer to open it in a permanent tab.

### Changed
- **Tabs remember where you were.** Switching away from a tab and back restores your exact scroll
  position — and for code, your cursor, selection, and folding too — instead of jumping to the top.

### Fixed
- Reopening a file you'd closed now starts at the top, rather than restoring the scroll position
  it had before you closed it.

## [0.17.0] — 2026-06-29

### Added
- **Spring-loaded folders.** While dragging, hover a collapsed folder for a moment and it expands
  so you can drop into nested folders; folders opened this way re-collapse if you drop elsewhere.
- **Drag a whole multi-selection.** Grabbing a selected row in the Explorer now moves/copies the
  entire selection (a folder and a file inside it are de-duped so nothing moves twice).
- **Name-collision dialog for drag-and-drop and import.** When a move/copy/import would overwrite
  an existing item you now get **Replace / Keep both / Cancel** (with an "apply to all remaining"
  option for batches), instead of the operation silently failing. Replacing a non-empty folder
  warns first.
- **Full keyboard control of the Explorer.** Arrow keys navigate, Enter opens/expands, **F2**
  renames, Delete deletes, Esc clears, and **Cut/Copy/Paste (Ctrl+X/C/V)** move or copy files
  without dragging (also in the right-click menu) — a keyboard alternative to drag-and-drop.

### Changed
- **The drop target is now precise.** Dragging over a folder highlights just that one folder row,
  so you can see exactly where the item will land — instead of lighting up the whole directory.
- **Renaming a file selects only the name, not the extension** (`component` in `component.tsx`),
  so a quick rename keeps the extension. Folders and dotfiles still select the whole name.

### Fixed
- **Renaming a file by only its capitalization now works** (e.g. `Readme.md` → `README.md`) on
  Windows/macOS, where it previously could be a no-op.
- Explorer name validation now rejects reserved Windows names (`CON`, `AUX`, …), invalid
  characters, and trailing dots before hitting disk.

## [0.16.0] — 2026-06-29

### Added
- **Compare any two refs in Review Changes.** The source picker now has a **Compare…** builder:
  pick a base and a target — each a branch, a commit, or (for the target) the working tree — and
  Review shows the difference. Branch-vs-branch and commit-vs-commit use a merge-base (three-dot)
  diff, like a pull request; a comparison against the working tree shows your uncommitted changes
  relative to the chosen ref. Identical refs show a "No differences" state.

### Changed
- **The Review source picker now lives on the git breadcrumb** (the row with the folder/branch
  pickers and the History/Review icons), shown whenever the Review tab is active, instead of inside
  the Review header.
- **Long diff lines now wrap** in Review Changes instead of showing a per-line horizontal
  scrollbar, so you can read a whole line without scrolling sideways.
- **Large/added files in Review Changes show a more compact portion** (~40 changed lines) before
  "Show all N lines", so a big new file no longer floods the view.

### Fixed
- **Opening Review from a commit's detail now works reliably.** The icon-only "Review changes"
  button in the commit detail overlapped the detail's close button, which was swallowing its
  clicks.

## [0.15.0] — 2026-06-29

### Added
- **Pick which commit to review from a searchable dropdown.** The Review Changes tab's source
  selector is now a full commit picker: search recent commits by hash, message, or author, pick
  one (or "Working tree"), or paste a commit SHA. Replaces the previous two-item toggle.
- **Collapse and expand individual file cards in Review Changes.** Click a file's header to
  collapse it to a single line, so you can scan a large changeset quickly and focus on the files
  you care about.

### Changed
- **Large and newly-added files in Review Changes now show a bounded portion** (the first ~300
  changed lines) with a "Show all N lines" / "Show less" toggle, instead of dumping an entire
  thousand-line file into the view.
- **The "Review changes" action on a commit's detail is now a clean icon button** (right-aligned),
  matching the Review icon used elsewhere, instead of a text button.

## [0.14.0] — 2026-06-29

### Added
- **Review a specific commit in the Review Changes tab.** The Review tab now has a source
  selector in its header: switch between the working tree and a commit. A **"Review changes"**
  button on a commit's detail (in the History tab) opens that commit's full changeset in the
  Review tab, using the same fast virtualized view as working-tree review.
- **Commit hashes in the terminal are clickable.** When a tool (e.g. Claude Code) prints a
  commit hash, Conduit detects it, verifies it's a real commit in the session's repo, and makes
  it a link that opens that commit in the Review Changes tab.

### Changed
- **The History tab's commit-detail pane remembers its size.** Dragging the pane taller (or
  using Up/Down on the seam) now persists across closing and reopening the tab — and across
  restarts — instead of resetting to the default height each time.

## [0.13.0] — 2026-06-29

### Added
- **The file explorer supports multi-select.** Ctrl/Cmd-click toggles a row in or out of the
  selection; Shift-click selects the contiguous range from the last clicked row; a plain click
  collapses back to a single selection — mirroring VS Code. Selected rows are marked for screen
  readers and carry a left accent bar so the selection reads clearly in high-contrast mode.
  (Keyboard selection and bulk actions on the selection are planned next.)
- **Editor tabs now use VS Code-style preview tabs.** Single-clicking a file (or opening it
  from a path link, search, go-to-definition, the Review view, etc.) opens it in one reusable
  *preview* tab (shown italic) that the next single-click replaces in place — so browsing files
  no longer buries you in tabs. Double-clicking the file or the tab, editing it, or dragging it
  promotes it to a permanent tab; a "Keep Open" item on the tab menu does the same from the
  keyboard. Opening a file that's already pinned just focuses it.
- **Open editor tabs are restored when you reopen Conduit**, including which tab is active and
  each tab's preview/pinned state (gated by the existing "restore sessions" setting). Tabs for
  files that no longer exist are kept and show a not-found state rather than vanishing.

### Changed
- **The Review Changes button moved out of the Changes tab** to sit next to "View commit
  history" in the git bar, so it's reachable from any sidebar tab and always available — even
  with no changes, where the Review page shows a "Nothing to review" message.

### Performance
- **The Review Changes view stays fast on large changesets.** The list of file cards is now
  virtualized — only the cards near the viewport are rendered (with their diffs fetched on
  demand) — so opening a review of hundreds or thousands of changed files is instant and scrolls
  smoothly instead of freezing. A single very large file is capped with a "Show remaining lines"
  expander.

## [0.12.5] — 2026-06-26

### Fixed
- **The repo picker now picks up a repo/worktree added while the folder is open.** A new
  sub-repo or git worktree created after opening the folder was only detected via a filesystem
  watch rooted at the active session's working directory — so one created elsewhere (e.g. a
  sibling worktree) stayed invisible in the picker until a restart. Detection now also re-runs
  on every project refresh (open / window focus / cwd change), so the new repo appears on its
  own.

## [0.12.4] — 2026-06-25

### Fixed
- **Collapsing a folder in the explorer no longer pops it back open.** A background refresh
  (on focus / file changes) re-reads expanded folders; if its reply arrived just after you
  collapsed one, the folder would re-expand. Loading a directory's contents no longer changes
  its expanded state — expansion is now a separate, explicit action.

## [0.12.3] — 2026-06-25

### Fixed
- **The editor breadcrumb's symbol no longer floats to the far right.** The enclosing
  function/method segment (e.g. `ƒ migrateStage`) now sits directly after the file name
  instead of being pushed to the opposite edge of the bar. Long paths still truncate
  ancestor folders first, keeping the file name and symbol readable together.

## [0.12.2] — 2026-06-25

### Changed
- **The repo picker + branch indicator now show over the Review and History tabs**, not just
  the terminal. Those views are scoped to the active repo — which you can still change from
  the file explorer while they're open — so the active repo stays visible and switchable there.

## [0.12.1] — 2026-06-25

### Fixed
- **Multi-repo git now tracks the active repo everywhere.** When a workspace held several
  sub-repos, only the branch indicator and the change *list* followed the picked repo —
  staging/unstaging/discarding ran in the opened parent folder (so it silently failed or hit
  the wrong repo), opening a change's diff used the wrong path, the Review tab resolved files
  against the parent, and any git action reset Changes to the parent. Every git surface
  (Changes, the diff/Review views, all actions, History) now resolves against one shared
  active-repo root, matching the picker.

## [0.12.0] — 2026-06-25

### Added
- **More keyboard shortcuts, matching VS Code.** Close the active editor tab with `Ctrl/Cmd+W`,
  cycle tabs with `Ctrl+Tab` / `Ctrl+Shift+Tab`, jump to a tab with `Ctrl/Cmd+1`–`9`, and focus
  the terminal with `` Ctrl+` ``.
- **Open an HTML file in your browser.** Right-click an `.html` tab (or use the command palette →
  "Open active file in browser") to view it rendered, since the editor itself shows source.

### Changed
- **App shortcuts now work while the editor is focused.** The command palette, quick-open,
  sidebar toggles, and other global shortcuts fire from inside the Monaco editor too (VS Code
  parity); only the editor's own editing keys (undo/redo) still stay with the editor.
- **The selected line no longer draws a box outline** — only its line number is highlighted.

### Fixed
- **Go to Definition is reliable now.** The project index was capped at 400 source files, so
  jumping into a definition in any file past the cap silently did nothing (this app alone has
  ~400 source files). The whole first-party tree is indexed now, and an explicit lookup that
  finds nothing (e.g. a symbol defined in a dependency) says so instead of doing nothing.

## [0.11.2] — 2026-06-25

### Changed
- **Rendered Markdown re-renders less.** The viewer no longer re-parses the whole document on
  unrelated re-renders (the syntax-highlighting/sanitize/math pipeline is now stable), so large
  Markdown files stay snappier. Internal cleanup only — no behavior change.

## [0.11.1] — 2026-06-25

### Fixed
- **Updating no longer drops your settings or open sessions.** Persisted state was written
  non-atomically and only asynchronously, so when the auto-updater force-killed the app to
  swap in the new version it could truncate `sessions.json` / `settings.json` mid-write — and
  the next launch lost your sessions and reset some settings to defaults. State is now written
  atomically (temp file + rename) and flushed synchronously on quit. (Protects every update
  *from this version onward*; it can't retroactively recover already-lost data.)

## [0.11.0] — 2026-06-25

### Added
- **Rendered Markdown now shows embedded HTML** — README-style blocks like
  `<div align="center">`, `<img width=…>`, `<details>`, `<sub>`/`<sup>` render instead of
  being dropped. The HTML is sanitized first (GitHub's schema), so `<script>`, inline
  event handlers, and `javascript:` URLs are stripped; math and code highlighting are
  unaffected.

## [0.10.0] — 2026-06-25

### Added
- **Multi-repo awareness.** Opening a folder that contains several git repositories now shows a
  repo picker (separate from the branch picker) that scopes the branch indicator, history, and
  Changes to one **active repo**. The active repo follows your context — terminal `cd`, the file
  you focus, an explorer click — and a manual pick stays **pinned** until you choose "Auto". The
  Files explorer still browses the whole tree. Single-repo projects are unchanged; toggle it in
  Settings → Workspace → Multi-repo picker.

## [0.9.0] — 2026-06-25

### Added
- **File-type icons in the Explorer**, with a chooser in Appearance → Explorer: **None**,
  **Minimal** (monochrome line icons), or **Colored** (per-language tint).
- **Type `exit` to close a session.** Exiting a plain shell now closes its session
  (warning first if it owns open editor tabs); coding-agent sessions keep their
  "Process exited / Restart" card.

### Changed
- **Git-ignored files and folders are dimmed in the Explorer**, so apps/desktop/packaging/dependency dirs
  (node_modules, dist, …) read as secondary while staying visible.
- **Syntax highlighting now covers ~70 file types** — Go, Rust, Kotlin, Swift,
  Terraform/HCL, Dockerfile, and many more.
- **The breadcrumb shows the full file name when there's room**, and a visible `…` when
  it has to truncate.
- **Closing an idle shell no longer asks for confirmation** — only a running agent or a
  session with open editor tabs prompts.

### Fixed
- **New files inside a new folder now each appear in the change list** (and as file-tree
  status dots), instead of only the containing folder showing up.
- **Review Changes stays responsive with many changed files** — removed redundant diff
  re-fetches and per-update re-rendering of every file card.
- **Terminal path links now resolve abbreviated paths** like `C:/project/.../file.tsx`
  (the elided middle is matched against the project's files).

## [0.8.5] — 2026-06-23

### Fixed
- **Clicking a path link opens it in the session you clicked from.** With two sessions open in
  the same folder (e.g. side-by-side in split view), clicking a file path in one session's
  terminal could open the document in the *other* session's editor. The clicked terminal's
  session is now authoritative, so the file always opens where you clicked.

## [0.8.4] — 2026-06-23

### Changed
- **The file explorer now shows build and dependency folders.** `dist`, `out`, `.next`, and
  `node_modules` are no longer hidden from the Files tree — only VCS/OS metadata (`.git`,
  `.DS_Store`, etc.) stays hidden, matching a standard code editor. Folders are read lazily, so
  large `node_modules` trees don't slow the tree down.

## [0.8.3] — 2026-06-23

### Changed
- **Context menus are consistent everywhere.** Right-click menus across the app (sessions, tabs,
  files/folders, change rows, board cards, canvas nodes) now follow one order — primary action
  first, then edit, then copy/reveal, with the destructive action always last and set apart.
  Labels are normalized to sentence case (e.g. "Close others", "Close to the right").

## [0.8.2] — 2026-06-23

### Fixed
- **Review Changes now scrolls with many files.** With a large change list the file cards were
  squashed into thin, unreadable slivers instead of the view scrolling. Cards now keep their
  full height and the list scrolls.

## [0.8.1] — 2026-06-22

### Fixed
- **History search box is vertically centered again.** The search field in the Git History
  toolbar sat slightly too high; it now centers correctly in its bar.

## [0.8.0] — 2026-06-22

### Changed
- **More terminal paths are clickable.** Paths printed in the terminal now link far more
  broadly: project-relative paths (`src/core/theme/accent.ts`, `webview/app.tsx`) **and** bare
  filenames (`accent.ts`, `README.md`), not just absolute and `./` / `../` paths. A bare
  filename is resolved against the whole project — if it matches one file it opens directly; if
  several files share the name, clicking opens a **dropdown to pick which one**. Only tokens
  that name a real file or folder become links.
- **The History tab's branch/ref filter is now the app's own dropdown.** It used a native OS
  `<select>` popup that clashed with the rest of the chrome; it's now Conduit's themed,
  keyboard-navigable dropdown with the same filtering (pick a ref or "All branches").

### Fixed
- **Deleted folders no longer linger in the recent-folders list.** A recent folder whose
  directory was removed or renamed is now hidden from the New Session list (clicking it would
  just fail). It's filtered at display time only — the entry stays in storage, so a remounted
  drive or a recreated folder reappears on its own.

## [0.7.3] — 2026-06-22

### Changed
- **General settings now match the Appearance tab.** Every setting sits in a titled, bordered
  subsection (Sessions, Workspace, Notifications, Accessibility, Logging, Reset) instead of a
  flat list with a single bordered "Logging" block standing out — so the two tabs look
  consistent.

## [0.7.2] — 2026-06-22

### Fixed
- **History list now fills the view.** The commit ledger only rendered a handful of rows with
  empty space below, because the virtualization measured the scroller's height before it
  existed (during the initial load) and never re-measured — so it stayed at zero. It now
  re-measures when the list mounts and fills the container.
- **History search box is vertically centered.** It used a native `search`-type field (which
  renders the text a hair high); it's now a plain text field like every other search box.
- **Commit detail has a close (×) button.** The detail panel now has an × in its top-right
  corner to dismiss it and return to the full-height history — no need to press Esc.

## [0.7.1] — 2026-06-22

### Changed
- **Commit detail now opens inline in the History view, not as a tab.** The History tab is a
  vertical split: the commit graph + list fills the pane, and **selecting a commit reveals its
  detail (message, author, changed files) in a panel below it** — with a **draggable seam** so
  you choose how much of each to see. The graph is full-height until you pick a commit. Opening
  a changed **file** still opens its diff as a full-width editor tab (preview / double-click to
  pin), so deep file review keeps its room while browsing commits stays in one place.

### Fixed
- **Branch button really has no background now.** The switchable branch name is a button, and a
  missing background reset let the OS's native button fill paint an off-palette pill at rest;
  it's now transparent like the rest of the indicator. (The earlier 0.7.0 fix only addressed a
  lingering focus ring, not this resting fill.)

## [0.7.0] — 2026-06-22

### Changed
- **Commit history opens in real editor tabs.** Reviewing a past change is no longer crammed
  into the History view's side drawer. The History tab is now just the commit graph + list;
  **clicking a commit opens it as its own tab** (full message, author, changed files), and
  **clicking a file opens that commit's diff** as a full-width editor tab — the same diff
  viewer (and side-by-side split) you use everywhere else. Browsing stays tidy: commit and
  diff tabs are **preview** tabs (italic, reused as you click) until you **double-click to
  pin** one for keeping/comparing.

### Fixed
- **Branch button no longer shows an odd background.** The branch name in the git indicator
  now reads as part of the bar — transparent at rest with a small dropdown caret — instead of
  a stray filled pill (a focus ring that lingered after opening the branch menu with the mouse).

## [0.6.0] — 2026-06-20

### Added
- **Multiple windows, and move a live session between them.** Open more than one Conduit
  window (command palette → "New window", or Ctrl/Cmd+Shift+N) and place them side by side —
  each window has its own tabs and sessions. Move a session to another window **without
  restarting the shell** (process, scrollback, and working directory all come along): use the
  session's right-click menu, or **drag its tab onto another window** — or onto the desktop to
  **tear it out into a brand-new window** at the drop point. Your **window layout is remembered**
  across restarts: quit with two windows and they come back as two windows with their sessions.
  Closing a window ends only its own sessions; closing the last one quits.
- **Switch git branches from the indicator.** Click the branch name at the top of a terminal to
  open a branch picker (filter as you type) and switch in place. It runs the checkout out of
  band — never typed into your shell — and **refuses when the terminal is busy or the working
  tree is dirty**, so it can't corrupt a running process or lose changes.
- **Git history — a multi-branch commit graph.** A button at the right of the git branch
  indicator opens a read-only commit graph for the repo: all branches, lanes and merges, and
  ref/HEAD badges. Click any commit to read its full message and changed files, then open a
  file to see that commit's diff in the usual diff viewer. **Search** commits by message,
  author, or SHA and **filter to a branch**; long histories stay smooth (virtualized) and the
  graph refreshes as the repo changes. Read-only — it never changes your branches or tree.
- **Logging you can turn on and hand over.** Settings → Logging lets you enable logging and
  pick a level (off/error/warn/info/debug/trace). Conduit writes rotating log files in its
  data folder (readable even in a packaged build), with secrets redacted, a "Reveal logs"
  button, a one-click **"Copy diagnostics"** bundle (logs + version/OS info) for bug reports,
  and a recent-log tail in Settings → About. On by default at `info`.

### Fixed
- **Session cards follow your shell.** A session card's folder and path now reflect where the
  terminal actually is after you `cd` around, instead of staying pinned to the folder it was
  launched in. (Sidebar grouping still stays by the launch folder.)
- **Manual sidebar reordering sticks.** Dragging a project group (or a card) to reorder it by
  hand no longer snaps back — the new order persists.

## [0.5.1] — 2026-06-19

### Fixed
- **Restored terminal history no longer vanishes on relaunch.** Reopening a session used to
  flash your previous scrollback for a split second and then wipe it as the shell restarted —
  on Windows, ConPTY clears and repaints the screen when it spawns, erasing the just-restored
  history. Conduit now parks the restored history in the scrollback buffer before the shell
  starts, so it survives the spawn: scroll up after a relaunch and your earlier output is
  right there, directly above the fresh prompt.

## [0.5.0] — 2026-06-19

### Added
- **Browse a web page inside Conduit.** Command palette → "Open web page…" opens any
  `http(s)` URL as a tab next to your terminals and editor: address bar, back/forward,
  reload/stop, the live page title on the tab, and a clear in-tab message when a page can't
  load. The "open in system browser" button hands the current page off to your default
  browser. Web tabs stay loaded when you switch away and back. Each page runs as an isolated,
  sandboxed guest — Conduit never injects itself into the sites you open.
- **"Open externally" / "Open with…" in the Explorer.** Right-click a file in the Files
  panel → "Open externally" opens it in its default app, or "Open with…" brings up the OS
  application chooser (Windows) so you can pick which app handles it.

## [0.4.0] — 2026-06-19

### Added
- **View PDFs inside Conduit.** Opening a `.pdf` now renders it in a built-in viewer instead
  of falling through to a "binary file" notice: continuous scrolling through every page,
  zoom (±, fit-width, fit-page), selectable/copyable text, in-document find with next/prev
  highlighting, and a collapsible sidebar with the document outline and page thumbnails.
  Keyboard: PageUp/Down, Home/End, Ctrl+F to find, Ctrl +/- to zoom, Esc to close find.
  Password-protected PDFs show an "unsupported" notice; very large files (over 50 MB) and
  corrupt files show a clear message rather than failing silently.
- **Open files in Conduit from the OS.** Right-click any file in Explorer → "Open with
  Conduit" opens it in Conduit's editor, rooted at the file's git repo (or its folder when
  it isn't in one). Conduit also registers as a selectable editor, so you can pick it under
  "Open with → Choose another app" and set it as the default app for common text/code/config
  types in Settings → Default apps. (Windows; uninstalling removes all the entries.)

## [0.3.0] — 2026-06-19

### Added
- **Git branch indicator in the terminal.** A clean, breadcrumb-style strip at the top of
  each terminal tab shows the current git branch (or a short SHA when detached), with
  markers for a linked worktree, an in-progress operation (rebasing, merging, …), and an
  uncommitted-changes dot. It updates as the shell changes directory or branch, and hides
  itself outside a git repo. Toggle it in Settings (on by default).

### Fixed
- **The document outline keeps the section you clicked selected.** In the Markdown outline,
  clicking the last — or second-to-last — of several short trailing sections no longer jumps
  the highlight to a different section; the one you picked stays active.
- **The quit confirmation waits for you.** Closing the app with running sessions no longer
  auto-dismisses the "you have sessions running" prompt and quits on its own after a moment;
  it now waits for an explicit Cancel or Quit.
- **Mermaid diagrams stay crisp when zoomed.** The fullscreen diagram zoom no longer
  pixelates at high zoom (the SVG scales vectorially), and its zoom toolbar now sits at the
  top-right, matching the image viewer.
- **Editor tabs don't resize when the strip overflows.** Opening enough tabs to overflow the
  strip no longer squishes them — tabs stay a constant size, and the horizontal scrollbar is
  now a thin 1px overlay that takes no layout space.

## [0.2.2] — 2026-06-18

### Fixed
- **The terminal mouse wheel scrolls history again under interactive tools.** When a
  full-screen tool like Claude Code turned on mouse tracking, the wheel stopped scrolling
  the terminal's scrollback — once you scrolled up you couldn't get back to the bottom
  except by pressing a key. The wheel now scrolls history in that case as expected, while
  still leaving the wheel to full-screen apps in the alternate screen (less, vim).
- **Dragging on a zoomed Mermaid diagram pans instead of selecting text.** In the
  fullscreen diagram viewer, a click-drag to pan no longer drag-selects the diagram's
  text labels.

## [0.2.1] — 2026-06-18

### Fixed
- **Auto-update works again.** 0.1.13 added a hardcoded Windows publisher name to the
  build, which made the updater require every download to be code-signed by that
  publisher — but the installers are unsigned, so updating from 0.1.13 failed with a
  signature ("checks failed") error. The publisher name is no longer hardcoded, so the
  updater verifies downloads by checksum (unchanged) without demanding a signature that
  doesn't exist. **Note:** because the rejected check runs in the *already-installed*
  app, anyone on 0.1.13 or 0.2.0 must install 0.2.1 manually once (from the Releases
  page); auto-updates resume normally afterward.

## [0.2.0] — 2026-06-18

### Added
- **Markdown math.** Inline `$…$` and block `$$…$$` LaTeX now renders as typeset
  equations (KaTeX).
- **GitHub-style alerts.** `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`,
  and `> [!CAUTION]` blockquotes render as colored callouts with icons.
- **Frontmatter card.** A document's leading YAML frontmatter renders as a tidy
  key/value metadata card instead of a stray horizontal rule.
- **Zoomable Mermaid diagrams.** Click a diagram (or its expand button) to open a
  fullscreen viewer — zoom with the wheel or buttons, pan by dragging or with arrow
  keys, reset to fit, and close with Esc. The diagram stays crisp at any zoom.
- **Document outline.** Docs with several headings gain an "Outline" toggle: a panel
  listing the headings that you can click to jump, with the current section
  highlighted as you scroll.

### Changed
- **Mermaid diagrams now match the app theme** (including light themes) instead of a
  fixed dark palette, and recolor live when you switch themes.

### Fixed
- **Heading links stay stable.** Heading anchor ids no longer drift when the rendered
  view re-renders, so in-document links keep working.

## [0.1.12] — 2026-06-18

### Fixed
- **New PowerShell sessions no longer crash on launch.** The real cause was the terminal
  pane recreating itself shortly after mount (its setup re-ran when the session's working
  directory or mono font first settled), which killed the just-started shell and instantly
  re-spawned it — and a Windows ConPTY shell re-spawned that fast dies with
  `STATUS_CONTROL_C_EXIT`, surfacing as "process exited" with only a manual restart to
  recover. The terminal/PTY now lives for the session's lifetime and is never torn down by
  working-dir, font, or theme changes. (The earlier 0.1.11 attempt addressed the wrong
  layer; this fixes the root cause.)
- **The live-cwd hook no longer appears as a stray command in PowerShell.** It had been
  typed into the shell's input, which PSReadLine echoed as a visible command at the first
  prompt; it is once again installed silently as a launch argument. Live-cwd tracking is
  unchanged.

## [0.1.11] — 2026-06-17

### Fixed
- **New Windows PowerShell sessions no longer exit immediately.** The live-cwd hook was
  passed on PowerShell's launch command line, which could kill a freshly spawned session
  during its startup (you'd see "process exited", and only a manual restart worked). The
  hook is now installed after the shell is up, so PowerShell starts reliably — live-cwd
  tracking is unchanged. Other shells (cmd, Git Bash, WSL) were unaffected.

### Changed
- **New Conduit app icon.**

### Fixed
- **Changes list: long file names no longer overlap the line-change counts.** A long
  path now truncates with an ellipsis (the folder prefix shortens first, keeping the
  file name readable), and the `+`/`-` counts sit flush to the right — with the row's
  Stage/Discard actions sliding in over that spot on hover.

## [0.1.9] — 2026-06-17

### Added
- **Drag files & folders from your OS into the Files explorer.** Drag from Windows Explorer
  (or Finder) onto the file tree to copy them into the project — drop on a folder to land
  them there, or on empty space to add them at the project root. Name clashes get a
  "(n)" suffix instead of overwriting; your originals are never moved.
- **Drag files & folders from your OS into a terminal** to insert their paths at the prompt
  (multiple at once), the same way dragging from the Files explorer already worked.
- **Live change monitoring.** Conduit now watches the active project's working tree and
  refreshes the Changes list, git decorations, and the file tree **the moment something
  changes on disk** — an agent edit, a terminal command, an external tool — instead of only
  when you refocus the window. The watch is debounced and skips noise (`node_modules`,
  `.git` internals, build output) so it stays light even on big repos.

## [0.1.8] — 2026-06-17

### Added
- **Drag a file from the Files explorer onto a terminal to insert its path.** Drop a file
  (or folder) on a terminal and its path is pasted at the prompt — normalized to your OS's
  separators and quoted if it contains spaces — so you can reference it in a command without
  typing it out.

### Changed
- **Scrollbars now appear only when you're hovering that section** instead of showing in
  every panel at once, so an inactive list isn't cluttered by a scrollbar you're not using.
- **The editor tab strip's horizontal scrollbar is slimmer and cleaner** — no constant track
  rail; a thin rounded thumb fades in only while you're over the tabs.

## [0.1.7] — 2026-06-17

### Changed
- **The "update ready" card is now pinned just above Settings** at the bottom of the
  sidebar, instead of scrolling at the end of the sessions list — so it's always in view
  when an update is staged.

## [0.1.6] — 2026-06-17

### Fixed
- **Rendered Markdown selection & copy cleaned up.** The faint "#" shown next to a heading
  on hover is no longer pulled into a text selection or copy. Selecting the whole document
  with **Ctrl+A** now selects only the Markdown content (not the entire app), and the
  right-click **Copy** now puts the formatted (rich) content on the clipboard — matching a
  manual selection + Ctrl+C — so pasting into another Markdown-aware editor keeps the
  formatting instead of dropping to raw text.

## [0.1.5] — 2026-06-17

### Fixed
- **"Session finished" notifications no longer repeat.** A session that keeps emitting a
  little output after finishing (a redrawing prompt or TUI) used to re-fire the desktop
  notification and taskbar flash over and over. Conduit now alerts you once and stays quiet
  until you open that session — a later finish alerts again.
- **The file explorer keeps its place when you switch sessions.** Expanded folders are
  remembered per project, so switching to another session and back no longer collapses the
  tree to the top.
- **Opening a file reveals it in the explorer.** However you open a file — the tree, search,
  the command palette, go-to-definition, or a terminal link — the Files panel now expands to
  it and highlights the row.

## [0.1.4] — 2026-06-17

### Added
- **Terminal scrollback survives a restart.** Each terminal session's recent output is
  persisted (a bounded 256 KiB window per session); when you reopen or relaunch the session
  after restarting Conduit, its prior history is restored into the terminal (marked with a
  dim `— restored —` line) instead of starting blank. On by default; toggle with the new
  "Persist terminal scrollback" setting.
- **"Open in Conduit" in the Explorer right-click menu:** right-click a folder (or the
  empty space inside one) and choose "Open in Conduit" to start a session rooted there —
  it opens in your running Conduit, or launches the app if it's closed.

### Changed
- **Installs and updates are now silent:** Conduit ships as a one-click installer, and
  applying an update no longer shows the installer wizard — pressing "Relaunch to update"
  simply updates and reopens the app.

## [0.1.1] — 2026-06-16

### Changed
- The "Check for updates" control in Settings → About is now a compact "Check now" button
  with an **inline status** — a green "Up to date" confirmation when current, live download
  progress, and a "Relaunch" action when an update is staged — instead of a transient toast.

## [0.1.0] — 2026-06-16

### Added
- **Automatic updates:** the app checks for updates on launch (and every 4 hours),
  downloads silently, and shows a card in the sidebar when a new version is ready.
  Click "Relaunch to update" to apply. A "Check for updates" button in Settings
  triggers a manual check. Updates are published via GitHub Releases.
- **Open files now refresh from disk:** if a file open in an editor or Markdown tab is
  changed on disk (by an agent, an external editor, or a terminal command), the tab updates
  to the new content. The active tab is also re-read whenever you switch to it or refocus
  the window. Your unsaved edits are never overwritten — a dirty buffer is left untouched.
- **Undo/redo for file operations:** create, rename, move, and copy in the Files explorer
  can now be undone and redone with Ctrl+Z / Ctrl+Shift+Z. Undo of a create or copy sends the
  file to the OS recycle bin (recoverable). The shortcut defers to the editor's own text
  undo while you're typing in a file, so it never hijacks editing.
- **Editor breadcrumbs (VS Code/Cursor-style):** a bar below the editor tabs showing the
  open file as clickable segments — directory path segments and in-file symbols. Each path
  segment opens a dropdown of its siblings (pick one to open it); each symbol segment lists
  the symbols at its level and jumps the editor to the one you choose, and the symbol chain
  follows your cursor.
- **The Files and Changes views now follow your terminal's working directory:** when a
  session reports a new directory (e.g. you `cd` in a PowerShell or bash session), the file
  tree, the Changes view, and the new directory row re-root to it live. The session still
  groups in the sidebar under the folder it was launched in. Toggle with the new "Track
  terminal working directory" setting (on by default).
- The Files tab now shows the session's current directory as a distinct row in the toolbar
  (its name, with the full path on hover).
- **Custom session icons:** right-click a session → "Set icon…" to choose from the full
  Lucide icon set in a searchable, categorized, virtualized picker (synonym search — e.g.
  "delete" finds the trash icon). Reset to the auto-derived icon any time.
- **Session status now shows on the icon** instead of a separate dot: a not-running session
  is dimmed, an actively-working one pulses, and one needing attention is accented.
- **OS notifications when a backgrounded session finishes:** taskbar flash + a system
  notification (clicking it focuses Conduit and the session). On by default; toggle in
  Settings.
- **Relaunch stale sessions after a restart:** a "Relaunch all stale sessions" command, an
  opt-in "relaunch on startup" setting, and a "— session relaunched —" marker.
- **Drag-and-drop in the Files tree:** drag a file/folder onto a folder to move it; hold
  Ctrl to copy. Path-guarded so operations can't escape the project root.
- The Changes tab now shows a count badge (accented when another tab is active) when a
  session has uncommitted changes.
- Searched files now open in (and switch to) the session they belong to, and the recent-files
  list is per-session.
- Find-in-files now matches file and folder **names**, not just contents: a name hit
  surfaces the file (even binary/oversize ones), highlights the matched name, and
  shows a "name" badge.
- Documentation layout and lifecycle convention (`docs/specs` + `archive/`, dated
  names, `INDEX.md`, per-run `docs/runs/`, this changelog). See ADR 0003.

### Fixed
- Session card layout: the icon now sits at the top-left, aligned with the name row (was
  vertically centered against the whole card), and is slightly larger.
- The editor breadcrumb bar now shares the editor/terminal background with a subtle divider,
  instead of reading as a separate band.
- A scrollable breadcrumb (or context-menu) dropdown can now be scrolled with both the
  mouse wheel and by dragging its scrollbar; it no longer dismisses itself the instant you
  try, and the scroll no longer "escapes" to the editor behind it.
- The Files view's directory/repo name is no longer smaller than the file and folder rows.
- The icon-picker search field now shows the same focus highlight as every other search box
  (the whole box, with the search icon inside the highlighted area) — and no longer draws a
  second, nested ring on the inner input.
- The Files view now has a single "Collapse all folders" action (the old expand toggle only
  expanded already-loaded folders).
- "Reveal in Explorer" on a session now opens the folder itself, not its parent.
- A long project path no longer overflows the session card.
- The close "✕" is hidden while renaming a session, so it can't be mistaken for cancel.
- Clicking a search hit in a Markdown file now scrolls to and highlights the match in the
  **rendered** view, not only in the editor.
- A session no longer gets renamed to a running command (e.g. "npm run security")
  when a tool sets the terminal title; genuine app titles and `/rename` still win.
- Editor tabs are scoped to their session — you no longer see another session's open
  editors, and switching sessions restores that session's own view.
- The terminal view stays pinned to the bottom on a large write (e.g. a big Claude
  Code edit) instead of stranding you mid-scroll, while leaving a scrolled-up user
  alone.

## 2026-06-11 — Round 3 ("mastermind" run, in progress)

### Fixed
- Sidebar-collapse flash and other optimistic-toggle reverts (settings echo no
  longer clobbers pending local changes).
- Unreliable save: global Ctrl/Cmd+S routed to the active document; visible save
  affordance; failures now surface as toasts; files served via go-to-def/recents
  are writable.
- Markdown rendered view now reflects saved content after a source edit; re-opening
  a file re-reads from disk.
- Diff side-by-side/inline toggle is honoured at narrow widths (no silent override).
- Three-dot menu triggers close on second click instead of reopening.
- Panel drag-dock works in both directions.
- A batch of renderer and host-side defects (palette scroll, shortcuts-while-typing,
  lost board edits, pty kill-race, settings validation, and more).

### Added
- Working Changes panel actions (stage/unstage/discard, per-file and bulk).
- Explorer create/rename/delete (path-guarded, trash delete, inline rename).
- Terminal find, clear, and right-click copy/paste menu.
- Editor depth: dirty-close confirm, Save All, Revert File.
- Markdown: clickable links (relative files open in-app, external in browser,
  anchors scroll), copy-code buttons, heading anchors.
- VS Code-style tab overflow: wheel scroll, open-editors dropdown, close left/right.
- Bulk git actions folded into a compact kebab menu (agent-first direction).
- App icon/logo wired as the window icon and into empty states.

## 2026-06-11 — Rounds 1 & 2

Large autonomous feature build across the editor, terminal, board, and canvas
surfaces. See `docs/runs/2026-06-11-round1/report.md` and
`docs/runs/2026-06-11-round2/report.md`.

## 2026-06-10 — v2 feature set

Tabs, background blur/opacity, cross-file go-to-definition, movable center pane,
sessions sort/filter, and the architecture canvas. See
`docs/runs/2026-06-10-v2-features/retro.md`.

## 2026-06-09

Standalone Electron app pivot; file browser + Monaco code viewer; embedded
agent terminals. See `docs/runs/`.
