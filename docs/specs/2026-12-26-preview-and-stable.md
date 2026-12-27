---
status: proposal
date: 2026-12-26
---

# Feature Spec: Preview and Stable releases

**Tier:** FULL   **Feature type:** UI (one setting and its states) and release process
**One-line request:** "Maybe we have two different types of releases. We might have a build that is only for me and it can
update as I use it and as I go … and then we would have a more stable build."
**Builds on:** [Mac app](2026-12-18-mac-app.md) §1 (signing), ADR 0007 (engine and terminals outlive the window),
[Feature flags](2026-11-07-feature-flags.md) (a proposal, still open) and the plan "Tests that can be trusted and resumed"
(pull request 5).

## 1. Problem frame

- **Job:** I work in Conduit all day on two machines. I want a change on both soon after it is merged, and a build I can
  fall back on when one goes wrong.
- **Actors:** the owner, on a Mac and a Linux machine; later, other people who only want Stable.
- **Today:** every change reaches the owner as a full public release. The last 40 releases, 16 November to 26 December
  2026, were all Stable ones (GitHub's release list). Each needs a clean run of the whole end-to-end suite.
- **Success:** a merged change is offered on both machines without anyone running a release command; a flaky scenario never holds up
  a Preview; Stable only has code that was used as a Preview first.
- **Non-goals:** two Conduits side by side; private builds (the repository is public); a staging Conduit Cloud (§8);
  percentage rollouts; building the feature flags.

## 2. The flow

| Stage | What must be true to go on | Who acts |
|---|---|---|
| Pull request | Checks pass. The author starts the end-to-end scenarios of what changed; nothing starts them by itself | Author |
| Merge to `main` | — | Owner, or an agent that was told to |
| **Preview** | Checks pass on `main`, and the packaged app opens on all three systems (§4) | Nobody |
| Use | The owner works in it. A fix is a new pull request, so a new Preview | Owner |
| Every night | The full end-to-end suite runs on `main`, as it does today. A failure blocks a Stable of that code, never the next Preview | Nobody |
| **Stable** | A chosen Preview, the full end-to-end suite and the Mac update test (§5) | Owner |

Where security sits, using the four groups of NIST's Secure Software Development Framework:

| Group | In Conduit |
|---|---|
| Prepare | The rules in `CLAUDE.md`, pinned tools and lockfiles |
| Protect | Signed Mac builds; publishing only from GitHub Actions; no signing secret in a pull request's reach |
| Produce | Secret scan, dependency audit and Semgrep on every pull request and in full before each Stable |
| Respond | A fix goes out as a Preview within one build, and as a Stable patch when Stable has the fault (§5) |

## 3. Versions and what is offered

- `main` holds the last Stable version, such as `0.84.0`. Its Previews are `0.85.0-preview.<n>`, where `<n>` always grows.
- **An app on Preview is only ever offered Previews.** It misses nothing, because `main` has every change that is in Stable. This matters: a Stable
  is made from a Preview some days old, yet `0.85.0` counts as newer than `0.85.0-preview.12`. If it were offered, older code would
  replace newer code and run on its files.
- electron-updater does this with `allowPrerelease` and the channel `preview`: it takes the newest release whose tag has that word. The word `beta` would not
  do, since the updater then takes Stables too (`GitHubProvider.js`, 6.8.9). Setting the channel turns on `allowDowngrade`, so the app turns that off again.
- With Stable, the app sets `allowPrerelease` to false itself, because the updater turns it on by itself in an app that is a Preview.
- electron-builder writes `latest.yml`, `latest-linux.yml` and `latest-mac.yml` for a Preview too. The updater asks for `preview*.yml` first and
  falls back to those.

| Setting | Installed | Newest Stable / Preview | Offered |
|---|---|---|---|
| Stable | 0.84.0 | 0.84.0 / 0.85.0-preview.3 | Nothing |
| Stable | 0.84.0 | 0.85.0 / 0.85.0-preview.12 | 0.85.0 |
| Preview | 0.84.0 | 0.84.0 / 0.85.0-preview.3 | 0.85.0-preview.3 |
| Preview | 0.85.0-preview.3 | 0.85.0 / 0.85.0-preview.12 | 0.85.0-preview.12 |
| Preview | 0.85.0-preview.12 | 0.85.0 / 0.85.0-preview.12 | Nothing |
| Preview | 0.85.0 | 0.85.0 / 0.85.0-preview.12 | Nothing until `0.86.0-preview.1`, the first Preview after the merge back |
| Just switched to Stable | any Preview | any | Nothing by itself (§6) |

## 4. Making a Preview

1. A push to `main` starts it. One runs at a time; if more changes arrive meanwhile, only the newest is built next.
2. It waits for the checks of that commit, not for the end-to-end suite. A Preview can therefore have a fault that the suite finds the following night.
3. Windows, Linux and Mac are built from one commit. The version is written to `package.json` **before** the build, because it is compiled into the app and the engine.
4. **Each built app is installed and opened on its own system.** Within 60 seconds the window shows the start screen, a new terminal answers a command, and the log has no
   `unhandled rejection`. On 26 December the Mac update test met a window that stayed empty. No scenario saw it, because they run the app unpackaged. The
   cause was that test's own build script, but a fault in the real packaging would look the same.
5. All files go to a draft, which becomes a GitHub pre-release in one step, so no app sees a Preview with files missing. If a system
   **fails**, nothing is published and the last Preview stays the newest.
   **No Mac free is not a failure.** GitHub sometimes has none: on 26 December it cancelled the Mac part of Conduit Lite 0.84.0, and Lite
   was published for no system until a second try. If the Mac build hasn't started 30 minutes after the other two are ready, Windows and Linux are published, and the Mac
   files are added when they have passed step 4. Until then a Mac that checks for updates must show "up to date", not an error. (See also §9.1.)
6. Its notes are the `[Unreleased]` section of `CHANGELOG.md`. `release-notes.mjs` needs that case; today it wants a section for the exact version.

`release.yml` leaves out tags with `-preview.`. A tag made by a workflow doesn't start it anyway, but one pushed by hand would.

## 5. Making a Stable

1. The owner names a Preview. The default is the newest one whose code passed a nightly end-to-end run. About 3 days of use is the advice.
2. A release branch starts **at that Preview's commit**. Its only new commit sets the version and gives the notes their heading.
3. The full suite, the Mac update test and the release checks run on it. Once milestone 2 of the test plan is built, the results of that night count for the same app,
   and only what is missing runs. Until then the full suite runs each time.
4. The owner publishes. The branch goes back into `main` through a pull request.
5. **The change log is put together by the command, not by Git:** the section `0.85.0` is exactly the release branch's text, and `[Unreleased]` keeps what `main` added since. A plain merge
   can silently put those newer notes under 0.85.0.

- **Patch:** the fix is merged to `main` first, so Preview has it. Then a branch from the last Stable tag gets it, and goes back into `main` the same way.
- **Stop a bad Stable:** mark it as a pre-release on GitHub. The Stable feed then gives the one before. Preview machines never take it. Apps that already have it need a patch.

## 6. In the app

**Settings → About → Updates** gets one choice next to the existing status: **Stable** or **Preview**.

- Stable: "Versions that were used as a Preview first."
- Preview: "Every change soon after it is made. Something may break."

| State | What shows |
|---|---|
| Setting is Preview | A "Preview" label at the version; the check runs every 30 minutes instead of every 4 hours |
| Switched to Preview | A check at once, then the states Updates has today |
| Switched to Stable while on a Preview | "You keep this Preview. To return to Stable, install it from the releases page. Read this first." with a link to the steps below |
| Switched to Stable with a Preview already downloaded | It isn't installed when Conduit quits. On a Mac, macOS already has it, so the text says that it will still be installed |
| Offline, or an app that can't update itself | The choice is saved; the message is the one Updates shows today |
| Two windows | Both show the choice, because the host owns it |

- **Default:** Stable. The owner's two machines are switched by hand once. The choice belongs to each machine.
- An update still waits for a click or a quit. A Preview never restarts Conduit by itself.
- What's New shows a Preview's notes; today it stays silent for a version with a suffix.
- **Accessibility:** a labelled radio group that works with arrow keys; "Preview" is text, never only a colour; status changes are announced politely.
- **Text:** through `CHROME_STR`. It uses the existing choice and label components, with a story for each new state.

### Going back to Stable

First by hand, with written steps and a backup. A button can follow if it is needed often (§10). What the steps must deal with, read in the code:

- **The engine.** An older app that meets a newer engine stops at the state `downgrade`, and that engine refuses to restart for it. So the newer Conduit gets a
  command, run before the older one is installed, that stops its engine the way an update does: agents keep running. `server.stopAll` would end them.
- **Terminals.** They belong to `hc` and keep running, unless the Preview brought another `hc`. The steps then say that they will end.
- **Newer files.** An older engine doesn't load a newer `sessions.json`, so the session list would be missing.

**The backup:** when a Preview is about to start its engine for the first time after a different version, it copies the files in `SERVER_FILE_VERSION`, plus `settings.json` and
`agents.json`, to a dated folder and notes their format versions. The newest three are kept. Left out: terminal history, logs, tokens and the network identity, so signing in again may be needed. Going back
restores a file only when its format has changed since the backup; every other file stays as it is now.

## 7. Two machines on different versions

This becomes normal: one updates before the other. Conduit has a protocol number for incompatible changes, and each machine says what it can do, such as `readsAhead`.

- A Preview works with the last Stable on the other machine. A new message is sent only when the other side said it understands it.
- **Nothing in CI checks this today.** `npm run test:compatibility:builds` exists, but no workflow runs it. Slice 2 runs it against the last Stable for each Preview.
- Conduit Cloud is updated first, and always works with the last Stable.

Conduit Lite stays on Stable. Neither of the owner's machines uses it: Awby is a full install.

## 8. Do we need a staging environment?

Not for the desktop app: Preview has that role. Conduit Cloud is a server, and there a staging copy is the usual answer. It isn't worth it yet: the owner is the only person who depends on
it, and tests run against a stand-in Cloud. **Build one when the first other person signs in.** Until then, a Cloud
change is rehearsed locally with the existing deployment check, backed up, and rolled out before the apps that need it.

## 9. Decisions Needed

1. **`high` Who approves the Mac build of a Preview? Needed before slice 1.** The signing certificate is in the GitHub environment `mac-signing`. Only `v*` tags can use it, and it
   waits for the owner's click each time. macOS takes an update only from the same certificate, so Previews need it too.
   - *Automatic (recommended):* a second environment with the same certificate, for `main` only, without the click. Whatever reaches `main` is then signed. `main` has no
     protection today, so it must first accept changes only through a pull request with green checks. Milestone 1 of the test plan comes before that, or an old secret or a new
     advisory would stop every merge. Checks that need a Mac are not among the required ones, since GitHub may have none.
   - *Keep the click:* Windows and Linux Previews are published without it. A separate run on the Preview's tag waits for the click and adds the Mac files. The Mac only looks at the newest Preview, so
     a click for an older one brings it nothing.
   - *Assumed until decided:* keep the click. The Mac then doesn't "update as I go".
2. **`high` May going back lose what was added since?** Assumed: yes, with the backup and the written warning.
3. **`normal` Awby and passwords.** A `.deb` asks for the password at each update; the AppImage doesn't. Assumed: Awby moves to the AppImage if it now runs the `.deb`. Not checked.
4. **`normal` Every merge, or once a night?** Assumed: every merge, since the owner wants changes as they go.

**Assumed, to measure while building:** the order of GitHub's feed and whether a bare tag shows in it; that Windows, `.deb` and macOS accept an older version by hand; the time from merge to offer.

## 10. Slices

1. **Previews exist:** build, open, publish; the backup; the written way back, tried once on each system. Install one by hand on each machine.
2. **Previews arrive:** the setting, the 30-minute check, the label, What's New, the compatibility check. Now both machines follow `main`.
3. **Stable from a Preview:** the release command starts from a chosen Preview, and puts the change log together.
4. *Later, if needed:* a "Go back" button; feature flags; deleting old Preview files; a staging Cloud.

Slices 1 and 2 are the smallest useful set. The order with the plan "Tests that can be trusted and resumed":

| Step | What | Why there |
|---|---|---|
| 1 | Test plan, milestone 1 | `main` can only require green checks once they are about the change |
| 2 | Slices 1 and 2 | Both machines follow `main` |
| 3 | Test plan, milestone 2 | Results are kept. It changes `release.mjs`, so it comes before slice 3 does |
| 4 | Slice 3 | A Stable reuses the results of the night |

Milestones 3 and 4 of the test plan fit anywhere in between.

## 11. Acceptance criteria

- When a commit reaches `main` and its checks pass, the system shall publish one Preview with the files of every system that §9.1 lets it sign.
- If a built app fails §4 step 4 on any system, then the system shall publish nothing.
- If no Mac has started 30 minutes after Windows and Linux are ready, then the system shall publish those two, and add the Mac files once they pass.
- While a Preview lacks its Mac files, when a Mac checks for updates, the app shall show that it is up to date.
- When the nightly suite fails on `main`, the next Preview shall still be published.
- While a Preview is being built, when several commits reach `main`, the system shall build only the newest of them next.
- For each row of §3's table, the updater shall offer what the row says, tested against a recorded feed.
- When a Preview tag is pushed by hand, `release.yml` shall not run.
- If the setting changes to Stable after a Preview was downloaded, then quitting shall not install it on Windows and Linux.
- When the engine of the other machine is the last Stable, a Preview shall open its sessions, type in them and show its files.
- When `main` has newer notes than a release branch, those notes shall still be under `[Unreleased]` after the branch went back.

```gherkin
Scenario: Back to Stable by hand
  Given 0.85.0-preview.3 runs with a terminal, the last Stable is 0.84.0, and both have the same hc
  When the person follows the written steps
  Then 0.84.0 starts with its sessions listed
  And the terminal is still running

Scenario: A Stable does not replace a newer Preview
  Given 0.85.0-preview.12 is installed with the setting Preview
  When 0.85.0 is released from 0.85.0-preview.7
  Then the app offers nothing
```

## 12. Who produces and who consumes

| Changed | Produced by | Consumed by |
|---|---|---|
| Version with `-preview.` | Preview workflow, in `package.json` before the build | Updater; `versionOrder` (handles it); `release-notes-decision.ts` and `changelogSection` (need it); `update-offer.ts` and `desktop-update.ts`, which update another machine; `mac-test-build.mjs` (refuses it today); `browser-releases.ts` (Stable only) |
| GitHub release list | Preview workflow, `release.yml` | Updater; `publishedTags` (skips pre-releases); Lite's `release-offer.ts` (`/releases/latest`, so Stable only); `/releases.json`; the README's download links |
| `v*` tags | Preview workflow, `release.mjs` | `release.yml`; the `mac-signing` environment; `previousReleaseBase` (Stable tags only); `git describe` in `release-notes.mjs`, which must skip Previews |
| Where a release starts | `release.mjs`, today only from the head of `main` | The e2e proof and the tag command, which both expect that |
| Installed runtimes | Each update | `gc.ts` keeps the newest two, so Previews push out the last Stable's. It must keep that one |
| The setting | Settings | Desktop main process (updater), About |
| State file backup | App start | The written way back |
