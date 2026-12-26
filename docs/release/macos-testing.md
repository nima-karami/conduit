# Testing Conduit on macOS (unsigned build)

Releases carry a signed Mac app that updates itself: see [macOS signing](macos-signing.md). This
page is about the manual test build.

CI produces an **ad-hoc-signed arm64** test build. It has no Developer ID signature or notarization, so macOS
Gatekeeper blocks it on first launch until you bypass it once (steps below).

> **arm64 (Apple Silicon) only.** This build will **not** launch on Intel Macs.
> **No auto-update** in this build, because it is unsigned. Updating means downloading a fresh one.
> Windows builds and auto-update are unaffected.

## 1. Get the build

1. Go to the repo's **Actions** tab → **Build macOS (unsigned)** workflow.
2. **Run workflow** (it's `workflow_dispatch` — build on demand) and wait for it to finish.
3. Open the run and download the **`conduit-macos-arm64-unsigned`** artifact (a zip
   containing `Conduit-<version>-mac-arm64.dmg`, `.zip` and blockmap files).

The `.zip` is the most resilient path — unzip and run, no disk image needed. Use the
`.dmg` if you prefer the drag-to-Applications flow.

## 2. First launch — bypass Gatekeeper (once)

Because the app is unsigned, macOS shows *"Conduit can't be opened because Apple cannot
check it for malicious software"* (or *"is damaged"*). Pick **one**:

**Option A — clear quarantine (most reliable on macOS 15 Sequoia):**

```sh
# Adjust the path to wherever you put the app:
xattr -dr com.apple.quarantine /Applications/Conduit.app
open /Applications/Conduit.app
```

**Option B — Open Anyway:** try to open the app once (it will be blocked), then go to
**System Settings → Privacy & Security**, scroll to the message about *Conduit*, and click
**Open Anyway**.

> The old right-click → **Open** trick is **no longer reliable** for fully-unsigned apps on
> recent macOS — prefer Option A or B.

The bypass is per downloaded copy: re-downloading a new build re-quarantines it, so repeat
the step after each update. This is expected for unsigned apps and isn't fixable without
signing.

## 3. Run

Conduit launches and runs normally on arm64: open a terminal session, browse files, and use
the core UI. Its background terminal engine appears as `conduit-hc` in the process list.
On upgrade, an existing compatible core keeps its live terminals until it next stops; the
renamed engine starts after that.

## Limitations of this build

- **arm64 only** — no Intel/universal build.
- **No auto-update**: macOS refuses updates to an unsigned app, so this build has no update feed.
- **Not distributable**: this is a personal test build, not a public download.

## Build locally on Apple Silicon

From a checkout with dependencies installed, run:

```sh
npm run verify # includes npm run build
node apps/desktop/packaging/fetch-runtime.mjs
node tools/verification/smoke-mac-hc.mjs
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --arm64 --publish never
```

The fetch step downloads and verifies the pinned arm64 Node and hc runtime, packaging the
engine as `runtime/hc/conduit-hc`. The smoke check exercises the Mac background service socket before packaging. The app is under
`dist/mac-arm64/Conduit.app`; the `.dmg` and `.zip` are under `dist/`.
