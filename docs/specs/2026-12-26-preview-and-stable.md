---
status: active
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
| **Preview** | Checks and the compatibility check pass on `main`. Each system then follows once its packaged app opens (§4) | Nobody |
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
- With Stable, the app sets `allowPrerelease` to false itself, because the updater turns it on by itself in an app that is a Preview.
- **Each system has its own newest Preview**, because a Preview can lack one system's files (§4). The app reads the release list itself, takes the newest Preview that has the
  update file of its system, and points the updater at that release: `setFeedURL` with the provider `generic`, the release's download address and
  `useMultipleRangeRequest: false`. Checked with electron-updater 6.8.9 against 0.84.0 and 0.85.0 for all three systems, without a real install.
- electron-builder writes `latest.yml`, `latest-linux.yml` and `latest-mac.yml` for a Preview too. The app sets no channel: with one, the updater asks
  for `preview*.yml`, and the provider `generic` doesn't fall back to the others. Without one, `allowDowngrade` stays off as well.

| Setting | Installed | Newest Stable / Preview | Offered |
|---|---|---|---|
| Stable | 0.84.0 | 0.84.0 / 0.85.0-preview.3 | Nothing |
| Stable | 0.84.0 | 0.85.0 / 0.85.0-preview.12 | 0.85.0 |
| Preview | 0.84.0 | 0.84.0 / 0.85.0-preview.3 | 0.85.0-preview.3 |
| Preview | 0.85.0-preview.3 | 0.85.0 / 0.85.0-preview.12 | 0.85.0-preview.12 |
| Preview | 0.85.0-preview.12 | 0.85.0 / 0.85.0-preview.12 | Nothing |
| Preview | 0.85.0-preview.3 | 0.84.0 / 0.85.0-preview.12, which lacks this system; preview.11 has it | 0.85.0-preview.11, and "Preview 12 isn't ready for this system yet" |
| Preview | 0.85.0-preview.11 | the same | Nothing, and the same sentence |
| Preview | 0.85.0 | 0.85.0 / 0.85.0-preview.12 | Nothing until `0.86.0-preview.1`, the first Preview after the merge back |
| Just switched to Stable | any Preview | any | Nothing by itself (§6) |

## 4. Making a Preview

1. A push to `main` starts it. One runs at a time; if more changes arrive meanwhile, only the newest is built next.
2. It waits for the checks of that commit and for the compatibility check (§7). **If one of them fails, no system gets this Preview.** It doesn't wait for the end-to-end suite, so
   a Preview can have a fault that the suite finds the following night.
3. Windows, Linux and Mac are built from one commit. The version is written to `package.json` **before** the build, because it is compiled into the app and the engine.
4. **Each built app is installed and opened on its own system.** Within 60 seconds the window shows the start screen, a new terminal answers a command, and the log has no
   `unhandled rejection`. On 26 December the Mac update test met a window that stayed empty. No scenario saw it, because they run the app unpackaged. The
   cause was that test's own build script, but a fault in the real packaging would look the same.
5. **Each system is published when its own build and step 4 have passed.** One that is late or fails never holds up the others. The first one makes the GitHub pre-release, the
   others add their files. A system's update file goes up last, so no app sees half a system.
   A system that fails gets one retry. After that it waits for the next Preview, and the summary of the run names it first. No free Mac counts as a failure too: GitHub cancels a job that no
   machine has taken, as it did on 26 December with the Mac part of Conduit Lite 0.84.0. The Mac has a run of its own, so waiting for one never holds up the next Preview.
6. Its notes are the `[Unreleased]` section of `CHANGELOG.md`. When nothing is noted there, they say so.

`release.yml` leaves out tags with `-preview.`. A tag made by a workflow doesn't start it anyway, but one pushed by hand would.

## 5. Making a Stable

1. The owner names a Preview. The default is the newest one whose code passed a nightly end-to-end run. About 3 days of use is the advice.
2. A release branch starts **at that Preview's commit**. Its only new commit sets the version and gives the notes their heading.
3. The full suite, the Mac update test and the release checks run on it. Once milestone 2 of the test plan is built, the results of that night count for the same app,
   and only what is missing runs. Until then the full suite runs each time.
4. The owner publishes all systems together, as today: if one fails, none is published. The branch goes back into `main` through a pull request.
5. **The change log is put together by the command, not by Git:** the section `0.85.0` is exactly the release branch's text, and `[Unreleased]` keeps what `main` added since. A plain merge
   can silently put those newer notes under 0.85.0.

- **Patch:** the fix is merged to `main` first, so Preview has it. Then a branch from the last Stable tag gets it, and goes back into `main` the same way.
- **Stop a bad Stable:** mark it as a pre-release on GitHub. The Stable feed then gives the one before. Preview machines never take it. Apps that already have it need a patch.

## 6. In the app

**Settings → About** gets one choice below the existing status of Updates, called Versions: **Stable** or **Preview**.

- Stable: "Versions that were used as a Preview first."
- Preview: "Every change soon after it is made. Something may break."

| State | What shows |
|---|---|
| Setting is Preview | The check runs every 30 minutes instead of every 4 hours |
| A Preview is installed | A "Preview" label at the version, whatever the setting is: a Stable must not call itself a Preview |
| Switched to Preview | A check at once, then the states Updates has today |
| Switched to Stable while on a Preview | "You keep this Preview. To return to Stable, read the steps first, then install it from the releases page.", with a link to each |
| Switched to Stable with a Preview already downloaded | It isn't installed when Conduit quits. On a Mac, macOS already has it, so the text says that it will still be installed |
| Offline, or an app that can't update itself | The choice is saved; the message is the one Updates shows today |
| A newer Preview exists without this system's files | "Preview 12 isn't ready for this system yet", never "up to date". The newest one that has them is offered, if it is newer than the installed one |
| No Preview has been published yet | "No Preview yet", not an error |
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
`agents.json`, to a dated folder and notes their format versions. The newest three are kept, and always the newest one made from a Stable, however old it is. Left out: terminal history, logs, tokens and the network identity, so signing in again may be needed. Going back
restores a file only when its format has changed since the backup; every other file stays as it is now.

## 7. Two machines on different versions

This becomes normal: one updates before the other. Conduit has a protocol number for incompatible changes, and each machine says what it can do, such as `readsAhead`.

- A Preview works with the last Stable on the other machine. A new message is sent only when the other side said it understands it.
- **Nothing in CI checks this today.** `npm run test:compatibility:builds` exists, but no workflow runs it. Slice 1 runs it against the last Stable for each Preview, and a failure stops
  the Preview for every system.
- Two machines can run different Previews. Slice 2 measures whether the version check between machines covers that, and fixes it if not.
- Conduit Cloud is updated first, and always works with the last Stable.

Conduit Lite stays on Stable. Neither of the owner's machines uses it: Awby is a full install.

## 8. Do we need a staging environment?

Not for the desktop app: Preview has that role. Conduit Cloud is a server, and there a staging copy is the usual answer. It isn't worth it yet: the owner is the only person who depends on
it, and tests run against a stand-in Cloud. **Build one when the first other person signs in.** Until then, a Cloud
change is rehearsed locally with the existing deployment check, backed up, and rolled out before the apps that need it.

## 9. Decisions

The owner decided 1, 2 and 4 on 26 December 2026. The third is still an assumption.

1. **Who approves the Mac build of a Preview?** Nobody, once `main` only takes checked changes. The signing certificate is in the GitHub environment `mac-signing`. Only `v*` tags can use it, and it
   waits for the owner's click each time. macOS takes an update only from the same certificate, so Previews need it too. They get a second environment with the same certificate, for `main`
   only, without the click. Before that, `main` must accept changes only through a pull request with green checks, which milestone 1 of the test plan makes possible. Checks that need a Mac are
   not among the required ones, since GitHub may have none. The owner makes both settings. **Until then the click stays:** the Mac part waits for it in its own run, and Windows and
   Linux don't wait.
2. **May going back lose what was added since?** Yes, with the backup and the written warning.
3. **Awby and passwords.** A `.deb` asks for the password at each update; the AppImage doesn't. Assumed: Awby moves to the AppImage if it now runs the `.deb`. Not checked.
4. **Every merge, or once a night?** Every merge.

**Assumed, to measure while building:** the order of GitHub's feed and whether a bare tag shows in it; that Windows, `.deb` and macOS accept an older version by hand; the time from merge to offer.

## 10. Slices

1. **Previews exist:** build, compatibility check, open, publish per system; the backup; the written way back, tried once on each system. Install one by hand on each machine.
2. **Previews arrive:** the setting, the 30-minute check, the label, What's New, the newest Preview per system. Now both machines follow `main`.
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

- When a commit reaches `main` and its checks and the compatibility check pass, the system shall publish one Preview, with each system's files as soon as that system has passed §4 step 4.
- If a check of the commit or the compatibility check fails, then the system shall publish nothing for any system.
- If a built app fails on one system twice, then the system shall publish the others without it and name it in the summary of the run.
- While a system's files are being uploaded, the app shall not be offered that Preview.
- While the newest Preview lacks this system's files, when the app checks for updates, it shall say so and offer the newest Preview that has them, if that one is newer than the installed one.
- When a fourth backup is made, the system shall still keep the newest one made from a Stable.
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
