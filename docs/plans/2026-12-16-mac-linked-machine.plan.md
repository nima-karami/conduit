# A Mac as a linked machine — implementation plan

**Request:** add a Mac (arm64 first) over SSH from Linux or Windows, as Linux and Windows x64 work today. **Tier:** FULL
**Read at:** `feat/linked-machines` `ee3ad859`. Another lane was editing this worktree during the read, so line numbers may drift.
**Tags:** `[M]` measured 2026-12-16 on the Mac (macOS 27.2, arm64) or on public downloads. `[R]` read from code. `[A]` assumption, not checked.

## Goal
"Add machine" with a Mac's SSH target installs or finds Conduit there, links it, and lists its agents.

## Architecture
The Mac becomes a third supported platform in one table, used by the install plan, the bootstrap, the link record and the links file. The remote scripts stay one `sh` family with a Darwin branch. The profile is the desktop app's own, so a Mac running Conduit.app is joined, not given a second server.

## Data flow
```
Linux/Windows server                                  Mac (sshd -> zsh -c -> sh)
 family probe ------------------------------------->  "sh"
 probe ------------------------------------------->   os=macos arch=arm64, profile, desktopProfile, guiLogin
 planInstall: attach | install | upgrade
 install: the Mac downloads node (nodejs.org) and hc (releases.herdr.dev), sha256-checked
          server JS + MCP shim are pushed over ssh
 ensure --------------------------------------->  node main.js --ensure-server -> hc core -> supervisor -> server
 dial: node main.js --link-stdio ---------------->   conduit-link.sock -> link up -> machine block stored
```

## What happens today
### Refusals
- The probe maps every non-Linux `uname` to `other`. `[R]` `src/network/remote-scripts.ts:271` `[M]` the unmodified probe, run on the Mac, returned `os:"other", arch:"arm64"`.
- The install plan supports two pairs only, so the bootstrap stops before copying anything. `[R]` `src/network/install-plan.ts:12-15`, `server/network/bootstrap.ts:406-408`
- `recordPlatform` stores no machine block unless the peer is Linux or Windows x64. `[R]` `server/network/link-manager.ts:284`. The hello itself calls macOS `other`. `[R]` `src/contracts/link-protocol.ts:223-227`
- The links file treats any other os or arch as corrupt, **and one bad record makes the whole file corrupt**. `[R]` `src/network/link-file.ts:100-112`, `server/network/link-store.ts:183-189`
- The types allow only `'linux' | 'windows'` and `'x64'`. `[R]` `src/contracts/machines.ts:5-6`, `src/contracts/ssh-link.ts:68-69`, `server/network/needs-person.ts:39`, `src/network/agent-setup-commands.ts:47`
- The bootstrap would treat any non-Windows remote as Linux: pins, binary names, arch. `[R]` `server/network/bootstrap.ts:59,277,411-413,439,484`

### Scripts and shell
- The family probe returns the `sh` line under zsh. `[M]` All six other `sh` scripts pass `sh -n` on the Mac (`/bin/sh` is bash there). `[M]` They have not been run there.
- `curl`, bsdtar, `shasum`, `sha256sum`, `base64 -d`, `df -Pk`, `unzip` exist. `node`, `systemctl`, `setsid`, `flock`, `ldd` and `loginctl` don't; the scripts already tolerate that. `[M]`/`[R]`
- A non-interactive SSH `PATH` is `/usr/bin:/bin:/usr/sbin:/sbin`. `[M]` The probe adds only `~/.local/bin` (`remote-scripts.ts:305`), so Homebrew CLIs are missed. A headless server and its sessions inherit that PATH. `[R]` `server/domain/index.ts:285-304`. Agent detection already searches the Homebrew directories. `[R]` `src/shells.ts:190-196`

### Binaries and signing
- **No new release asset is needed.** Node and hc come from public pins that already include `darwin-arm64`. `[R]` `build/runtime-pins.json:24-43`. The server JS and shim are pushed by the controller. `[R]` `bootstrap.ts:297-320`
- The release workflow publishes Windows and Linux builds only; macOS is a manual, unsigned workflow artifact. `[R]` `.github/workflows/release.yml`, `build-mac.yml`. That doesn't block this.
- The pinned Node and hc are signed with a Developer ID and hardened runtime. `[M]` The copies inside Conduit.app are re-signed ad hoc, so their hashes differ from the pinned binaries. `[M]` A Mac controller therefore can't push its binaries to another Mac; that Mac must download them.
- Files written by `curl` and `tar` over SSH should get no quarantine mark, so no notarization step is expected. `[A]`, checked in T2.4. The app's own copies carry only `com.apple.provenance` and run. `[M]`

### Paths and sockets
- The app's profile is `~/Library/Application Support/conduit`. `[M]` The probe would pick `~/.config/conduit`, which doesn't exist there. `[M]` Using it would start a second server beside the app's.
- The app's hc socket `cadc7202.sock` matches the digest of that profile path, so an SSH start with the same string finds the same instance. `[M]` The digest is case-sensitive: the path must be spelled `conduit`. `[R]` `src/instance-digest.ts`
- Socket limits already allow for macOS (100 bytes for ours, 103 for hc). `[R]` `src/instance-names.ts:11-13`. In-profile sockets fit usernames up to 36 characters; longer ones fall back to `$TMPDIR`. `[M]` (computed). `$TMPDIR` is the per-user folder in an SSH session too, and the bridge reads the recorded endpoint rather than deriving it. `[M]`/`[R]` `server/lifecycle/link-stdio-bridge.ts:13-16`
- `/tmp` is a symlink to `/private/tmp`. `[M]` File confinement compares real paths on both sides. `[R]` `src/network/fs-confine.ts:37-42`
- **Gap:** the deny-list is case-exact off Windows, so on a case-insensitive Mac a peer can create a new `.ENV`, which is the same file as `.env`. `[R]` `src/network/fs-deny.ts:26-30`. Existing files should be caught by the real-path check, if macOS returns the on-disk spelling `[A]`. `[R]` `fs-confine.ts:40-41`

### Start, persistence, coexistence
- hc detaches itself. From the app it starts through a one-shot launchd job. `[M]` Its built-in notes say "SSH starts stay direct". `[M]` (text in the binary). No LaunchAgent of ours is needed for parity: Linux doesn't restart the server after a reboot either. `[R]` `server/lifecycle/ensure-server.ts:153-188`
- With no `loginctl`, ensure reports survival as unknown and the bootstrap stores `false`. `[R]` `ensure-server.ts:124-133`, `bootstrap.ts:486`
- **Risk:** in an SSH session, `security show-keychain-info` fails with "User interaction is not allowed". `[M]` An agent CLI that keeps its login in the Keychain may look logged out when the server was started over SSH. `[A]` A server started by the app isn't affected. `[A]`
- **Upgrade hazard:** a newer controller restarts an older server. `[R]` `install-plan.ts:38-40`, `ensure-server.ts:162-187`. An older app that meets a newer server goes to `downgrade` and stops connecting. `[R]` `electron/server-lifecycle.ts:352-355`. The Mac build has no auto-update (`docs/release/macos-testing.md`), so the app would stay unusable until a new build is installed by hand.
- Removing a machine only forgets it on the controller; nothing is uninstalled on any OS. `[R]` `webview/machines-strings.ts:127`. The Mac keeps that, and must, because the runtime folder belongs to the app too.

### Risks
- If writing `server-version` fails, the server logs the failure and a stale record can remain. Ensure can then run a newer recorded runtime and restart an older running desktop server.
- A crash can leave an old `server-version` record. If Conduit.app is replaced but has yet to run, attach can start the old recorded version while its runtime remains installed.

### CI and the owner's pair
- E2E skips macOS. `[R]` `test/e2e/platform.mjs:8`. `build-mac.yml` was last green on 2026-11-05; its latest run (49943915799) passed the hc smoke step and failed `verify` with 14 tests in 10 files. `[M]`
- **This Mac already links to this computer**. `[M]` Adding it back is refused as `identity-conflict`. `[R]` `link-manager.ts:560-561`. Slice 5 of the linked-machines plan removes that and needs protocol minor 13 on both sides.

### Decisions already made in the docs
- Linked-machines plan, Decisions Needed: macOS "is its own piece of work". Its spec and ADRs 0001 to 0007 set no rule against a Mac remote. ADR 0007 covers the three processes and is kept.

## Settled here
1. Platform name is `macos` on the wire, in records and in the probe. No protocol bump: an older peer drops an unknown os and keeps the hello. `[R]` `link-protocol.ts:1062-1063`
2. On macOS the profile is always `$HOME/Library/Application Support/conduit`; `XDG_CONFIG_HOME` is ignored, as Electron does.
3. A Mac that has the desktop app is never upgraded by a controller (see Decisions Needed 1).
4. A links file holding a Mac is written as version 4, others stay version 3. An older build then opens it read-only instead of setting it aside as corrupt.
5. A Mac controller still can't push its own binaries. The refusal text it gets today is correct.

## Out of scope
Signing and notarizing Conduit.app; start at boot; uninstalling from a remote; Linux arm64; nvm-only CLIs (installed on neither `~/.local/bin` nor Homebrew paths); the macOS-red unit tests outside the files below.

## Contracts
```ts
// src/contracts/machines.ts
export type MachineOs = 'linux' | 'windows' | 'macos';
export type MachineArch = 'x64' | 'arm64';
export interface MachineMeta { os: MachineOs; arch: MachineArch; /* rest unchanged */ }
// src/contracts/ssh-link.ts     BootstrapSummary.os: MachineOs; BootstrapSummary.arch: MachineArch

// src/network/machine-platform.ts  (new) — the one list of machines Conduit can run on
export type MachinePlatform =
  | { os: 'linux'; arch: 'x64'; pin: 'linux-x64'; node: 'linux' }
  | { os: 'windows'; arch: 'x64'; pin: 'win32-x64'; node: 'win32' }
  | { os: 'macos'; arch: 'arm64'; pin: 'darwin-arm64'; node: 'darwin' };
export function machinePlatformOf(os: unknown, arch: unknown): MachinePlatform | null;

// src/contracts/link-protocol.ts
export type HelloOs = 'linux' | 'windows' | 'macos' | 'other';      // helloPlatform('darwin', a) gives 'macos'

// src/network/remote-scripts.ts
export interface MacFacts { desktopProfile: boolean; guiLogin: boolean }
export interface ProbeResult { os: 'linux' | 'windows' | 'macos' | 'other'; mac?: MacFacts; /* rest unchanged */ }
//   `mac` is present exactly when os is 'macos'; absent or malformed there => { error: 'bad_probe' }
export function ensureCommand(f: ShellFamily, o: { /* unchanged */ loginSession?: boolean }): RemoteCommand;   // Slice 3 only

// server/network/bootstrap.ts
export type PinKey = MachinePlatform['pin'];
// src/network/fs-deny.ts
export function isDenied(absPath: string, foldCase?: boolean): boolean;   // default: process.platform === 'darwin'
// src/network/agent-setup-commands.ts
export function setupCommand(cli: AgentCli, os: MachineOs, step: AgentSetupStep): string;
```
Errors keep their codes: an Intel Mac gets `remote_unsupported {os:'macos', arch:'x64'}`; a failed download `install_failed/download`; a wrong hash `install_failed/checksum`; a server that won't start `install_failed/start`.
No `StartMethod` is added: attach runs the *installed* version's `main.js`, and an older one rejects an unknown `--start`. `[R]` `server/lifecycle/ensure-args.ts:34-39`

## Producer/consumer map
| Behavior | Produced by | Consumed by | Touched |
|---|---|---|---|
| Probe os, arch, mac facts | `SH_PROBE` | `parseProbe`, `planInstall`, bootstrap | All. The PowerShell probe never reports macOS, so it doesn't change |
| Hello os | `helloPlatform` | `recordPlatform` | Both. Older peers drop it (Settled 1) |
| Machine block | bootstrap summary, `recordPlatform` | links file, `machines.ts`, setup pane | All; `machines.ts` passes os through as a string |
| Links file version | `serializeLinksFile` | `parseLinksFile`, older builds | Both |
| Deny rule | `isDenied` | fs-serve, git-serve, fs-confine, library, attachments, app-control tools | Producer; every caller uses the default |

## File map
| Path | Action | Slice 2-5 overlap |
|---|---|---|
| `src/network/machine-platform.ts` | create: platform table | none |
| `src/contracts/machines.ts`, `src/contracts/ssh-link.ts` | modify: types | none |
| `src/network/agent-setup-commands.ts`, `server/network/needs-person.ts` | modify: macOS setup commands | none |
| `src/network/remote-scripts.ts` | modify: Darwin branch | none |
| `src/network/install-plan.ts`, `server/network/bootstrap.ts` | modify: plan and install | none |
| `src/network/fs-deny.ts` | modify: case folding | none |
| `src/contracts/session-identity.ts` | modify: `network/links.json` to 4 | none |
| `src/conduit-mcp/machine-errors.ts` | modify: hint at :60 | none |
| `src/network/link-file.ts` | modify: validation, version | **Slices 4, 5** |
| `src/contracts/link-protocol.ts` | modify: `HelloOs` | **Slices 2, 4, 5** |
| `server/network/link-manager.ts` | modify: `recordPlatform` | **Slices 4, 5** |
| `test/e2e/net-ssh-bootstrap.e2e.mjs` | modify: run on macOS | none |
| `.github/workflows/mac-remote.yml` | create: macOS runner job | none |
| `CHANGELOG.md`, `docs/release/macos-testing.md` | modify | **CHANGELOG: every slice** |
| Unit tests named below | modify or create | `network-link-*` and `link-protocol` tests: **2, 4, 5** |

## Slices
### Slice 1: Every layer knows macOS (nothing enabled yet)
**Check:** `npx vitest run test/unit/machine-platform.test.ts test/unit/remote-scripts.test.ts test/unit/agent-setup-commands.test.ts test/unit/fs-deny.test.ts test/unit/network-link-file.test.ts test/unit/link-protocol.test.ts test/unit/network-link-manager.test.ts`
**Parallel groups:** G1: T1.1 · G2: T1.2, T1.3 (in order) · G3: T1.4 · Serial, after G1 and after the linked-machines lane hands over its files: T1.5, T1.6

**T1.1 Types and setup commands.** Files: `src/contracts/machines.ts`, `src/contracts/ssh-link.ts`, `src/network/agent-setup-commands.ts`, `server/network/needs-person.ts`, `test/unit/agent-setup-commands.test.ts`. The macOS table equals Linux's, except Codex install: `curl -fsSL https://chatgpt.com/codex/install.sh | sh` (live, supports darwin, installs to `~/.local/bin` `[M]`), because a Mac often has no npm. `PATH` also gets `/opt/homebrew/bin:/usr/local/bin`. Call site: `needs-person.ts:98`.
- [ ] Failing: 'macos codex install uses the standalone installer' — contains `chatgpt.com/codex/install.sh`, not `npm`.
- [ ] Failing: 'every macos command ends with the done line and has Homebrew on PATH'. Linux and Windows strings stay byte-identical (existing tests).

**T1.2 Probe.** Files: `src/network/remote-scripts.ts` (`SH_PROBE`, `parseProbe`, `OSES`), `test/unit/remote-scripts.test.ts`. On Darwin: `OS=macos`; the profile of Settled 2; arch `arm64` when `sysctl -n hw.optional.arm64` is 1, even if `uname -m` says x86_64 (Rosetta); `desktopProfile` is true if either `/Applications/Conduit.app` or `$HOME/Applications/Conduit.app` exists, or the profile has `Local State`, `windows.json`, or a `SingletonLock` symlink (including a dangling symlink); `guiLogin` = `launchctl print gui/$(id -u)` exits 0 (it does over SSH `[M]`). Homebrew directories join the CLI lookup on Darwin only. Tests use `fakeBin` for `uname`, `sysctl` and `launchctl`, so they run on ubuntu.
- [ ] Failing: 'a Darwin remote reports macos, arm64 and the app profile' — `userData === home + '/Library/Application Support/conduit'`, with `XDG_CONFIG_HOME` set.
- [ ] Failing: 'an x86_64 uname under Rosetta is arm64'. 'each desktop marker alone sets desktopProfile, while an SSH-only runtime does not'. 'agent lookup includes both macOS bin directories'. 'guiLogin is false when launchctl fails'.
- [ ] Failing: 'macos without mac facts is bad_probe'. 'installed versions are read from a profile path with a space'.
- [ ] The two host tests that expect `linux` (:185 and the glibc one) use a fake `uname`, so they stop failing on a Mac.

**T1.3 PATH at start.** Files: as T1.2 (`SH_ENSURE`). On Darwin, prefix `PATH` with `$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin` and export it before `exec`.
- [ ] Failing: 'ensure on Darwin starts node with Homebrew on PATH' — a script echoing `process.env.PATH` starts with that prefix. 'ensure on Linux leaves PATH alone'.

**T1.4 Deny-list on a case-insensitive disk.** Files: `src/network/fs-deny.ts`, `test/unit/fs-deny.test.ts`.
- [ ] Failing: 'folds case when asked' — `isDenied('/Users/u/p/.ENV', true)` and `isDenied('/Users/u/p/.SSH/id', true)` are true.
- [ ] The existing 'matches POSIX names exactly' passes `false` explicitly, so it holds on any host.

**T1.5 Platform table and links file.** Files: create `src/network/machine-platform.ts`, `test/unit/machine-platform.test.ts`; modify `src/network/link-file.ts`, `src/contracts/session-identity.ts`, `test/unit/network-link-file.test.ts`. `parseMachine` accepts a pair only through `machinePlatformOf`. `serializeLinksFile` writes `version: 4` when any record's machine os is `macos`; the in-memory `LinksFile.version` stays 3. Guest links stay at 3.
- [ ] Failing: 'macos arm64 round-trips and is written as version 4'. 'a file with no Mac is still written as version 3'.
- [ ] Failing: 'macos x64 and linux arm64 are not supported pairs'. Existing 'unknown os is corrupt' (`darwin`) still passes.

**T1.6 Hello and record.** Files: `src/contracts/link-protocol.ts` (`HelloOs`, `HELLO_OSES`, `helloPlatform`), `server/network/link-manager.ts` (`recordPlatform`), `test/unit/link-protocol.test.ts`, `test/unit/network-link-manager.test.ts`. Consumes `machinePlatformOf`.
- [ ] Failing: `helloPlatform('darwin','arm64')` equals `{os:'macos',arch:'arm64'}`; the old `darwin` to `other` line changes with it.
- [ ] Failing: 'a Mac peer's hello writes its machine block' — `{os:'macos',arch:'arm64',version:'9.9.9'}`, using `forgingStream`.
- [ ] Guard: 'an older Mac that says other leaves an existing macos block untouched'.

### Slice 2: Install, attach, start
**Check:** `npx vitest run test/unit/install-plan.test.ts test/unit/bootstrap.test.ts test/unit/machine-errors.test.ts`, then the `mac-remote` workflow green on a macOS runner.
**Parallel groups:** G1: T2.1, T2.2 (in order) · G2: T2.3 · Serial: T2.4

**T2.1 Install plan.** Files: `src/network/install-plan.ts`, `test/unit/install-plan.test.ts`. Supported pairs come from `machinePlatformOf`. A Mac desktop profile allows only `attach` to its own recorded version, whether older, equal or newer, when the link major matches and the version is installed. A different link major stays `incompatible`. A missing record or missing recorded runtime gives `{ kind: 'desktop-closed' }`. Macs without a desktop profile follow the Linux install and upgrade rules. Merge together with T2.2: alone it would install Linux binaries on a Mac.
- [ ] Failing: 'installs on macos arm64'. 'attaches to an older server on a Mac that has the app'. 'upgrades an older server on a Mac that never had it'. 'macos x64 is unsupported'. A desktop profile without a record (even with installed versions), or with a running older server whose recorded runtime is missing, gives `desktop-closed`.

**T2.2 Bootstrap.** Files: `server/network/bootstrap.ts`, `test/unit/bootstrap.test.ts`. `Ctx` holds the `MachinePlatform` in place of `os`; pins by `platform.pin`, names by `runtimeBinaryName(…, platform.node)`, `sameOs` = `local.platform === platform.node && local.arch === platform.arch` (never true for a Mac), summary from the platform. `fixturePins` gains `darwin-arm64`. Desktop attach runs the recorded version’s own main.js. For `desktop-closed`, return `remote_app_closed` before downloading, pushing or invoking ensure. Test that all three calls are absent for each refusal.
- [ ] Failing: 'a Mac downloads the darwin-arm64 pins' — URLs end `darwin-arm64.tar.gz` and `herdr-core-macos-aarch64.tar.gz`.
- [ ] Failing: 'paths with a space reach ensure and the endpoint whole' — `ssh.mainJs` is under `/Users/u/Library/Application Support/conduit/runtime/1.2.3/`.
- [ ] Failing: 'a Mac whose app is running the same version copies nothing' — no download or push calls, `reused: true`.
- [ ] Failing: 'a failed download on a Mac is install_failed download and nothing is pushed'.

**T2.3 Words.** Files: `src/conduit-mcp/machine-errors.ts` (hint: "it runs on linux x64, windows x64 and macOS on Apple silicon"), `test/unit/machine-errors.test.ts`, `CHANGELOG.md`, `docs/release/macos-testing.md` (Remote Login must be on; folders macOS protects; a sleeping Mac is offline).
- [ ] Failing: 'the unsupported hint names macOS'.

**T2.4 Real install on a macOS runner.** Files: `test/e2e/net-ssh-bootstrap.e2e.mjs`, `.github/workflows/mac-remote.yml`. On darwin the scenario makes the remote home with `mkdtemp('/tmp/cdt-')` (short socket paths, and it covers the `/tmp` symlink), sets `FAKE_SSH_HOME` to it, sets `SSH_CONNECTION` so hc starts directly, leaves `CONDUIT_E2E_NO_DOWNLOAD` unset so the pins are really downloaded, and passes `{home}` to `teardownNames`. Job on `macos-latest`: `npm ci`, `npm run build`, `node build/fetch-runtime.mjs`, the seven Slice 1 and three Slice 2 unit files, then `node test/e2e/net-ssh-bootstrap.e2e.mjs`. Triggers: `workflow_dispatch`, and pull requests touching `src/network/**`, `server/network/**`, `server/lifecycle/**` or `build/runtime-pins.json`. It does not run the full `verify`, which is already red on macOS.
- [ ] The scenario's own asserts: installed, server answers hello, link up, second run `reused`.
- [ ] New assert on darwin: `xattr` on the installed `node` and `conduit-hc` lists no `com.apple.quarantine`.
- [ ] First run doubles as the proof that `startServer` works on macOS `[A]`. If it doesn't, that is the fix to make, not a skip.

### Slice 3: Clean install and desktop attach smoke checks
**Check:** the `mac-remote` job passes on the clean macOS runner. On the real Mac, a stopped desktop server gives `remote_app_closed` and a running one links with the same server PID before and after.
**Parallel groups:** none; serial.

**T3.1 Clean install on the macOS runner.** The lead dispatches `mac-remote` for the candidate ref. The runner has no system-wide Conduit.app. The T2.4 scenario uses its disposable home, downloads and verifies the actual pins, links the newly installed server, and confirms reuse on a second bootstrap. The teardown checks shutdown and remaining profile processes. A temporary HOME on a Mac with `/Applications/Conduit.app` still sees that bundle and therefore follows desktop protection.

**T3.2 Deferred Keychain measurement.** Needs an approved disposable macOS user or a macOS runner. Leave setup to the owner and lead.
- [ ] Start a disposable test server under SSH in that environment. In one of its sessions run `security show-keychain-info` against the test user's login Keychain. Record the exit code and whether the server is still up after SSH disconnects.
- [ ] Repeat with `SSH_CONNECTION`, `SSH_CLIENT` and `SSH_TTY` unset at start. Record the same two results to decide whether T3.3 applies.
- [ ] Shut down and remove only the disposable profile. Capture the exit codes and server liveness for both runs without saving Keychain output.

**T3.3 Start in the login session — only if T3.2 fails directly and passes through launchd.** Files: `src/network/remote-scripts.ts`, `server/network/bootstrap.ts` and their tests. `loginSession: true` makes `SH_ENSURE` unset those three variables before `exec`; the bootstrap passes `probed.mac?.guiLogin === true`.
- [ ] Failing: 'loginSession drops the SSH variables'; 'a Mac with nobody logged in keeps the direct start'.
- If both fail: ship without it and say in the docs that such CLIs need Conduit open on the Mac.

**T3.4 Deferred desktop protection and attach on the real Mac.** The owner and lead run this together with `/Applications/Conduit.app`, a compatible minor-13 or newer build, and the SSH account's real profile.
- [ ] With the owner, record the build/version and runtime directory listing. Ask the owner to stop the desktop server and confirm it is down. From Linux or Windows, use **Add machine** and capture the `remote_app_closed` response and the unchanged runtime listing.
- [ ] Ask the owner to open Conduit and confirm its server answers. Record its PID and runtime listing. Retry **Add machine** and capture `reused`, the link state and the agents visible from the controller.
- [ ] Record the desktop server PID and runtime listing again. Both match the running-app baseline, and the desktop app still works.

## What Intel needs
One row in `MachinePlatform` (`macos`/`x64`/`darwin-x64`) and one `darwin-x64` entry in `build/runtime-pins.json`. Both downloads exist `[M]`: Node `dfd0dbd3e721503434df7b7205e719f61b3a3a31b2bcf9729b8b91fea240f080`, hc `herdr-core-macos-x86_64.tar.gz` `e0fb56a1ed6209bfff082ad78344e2b5847fbe3122db55df355d5bbb4c2a8e33`. About two tasks, plus an Intel machine or runner to prove it. Packaging the desktop app for Intel is separate (`build/check-runtime.mjs:11`).

## Verification
- Per task: the named failing test, then passing: `npx vitest run <file>; echo "exit=$?"`.
- Per lane: `flock /tmp/claude-1000/conduit-gate.lock npm run verify:quick; echo "exit=$?"`. On the merged tree: the same with `npm run verify`.
- Regression: `npm run e2e:remote -- net-ssh-link net-machines net-machines-ui net-agent-setup`; `net-ssh-bootstrap` on Linux, since it skips Windows.
- From Windows: the install commands may pass cmd.exe's 8,191-character limit only on a *remote* running cmd.exe, so a Windows controller isn't affected `[R]` `remote-scripts.ts:927`. One manual add from Windows is still needed.

## Deviation rule
If a task's assumption is wrong, the task stops and fixing the misaligned piece becomes the work. Never a shim, second copy, special case, widened type or fallback around it. No gate is skipped, narrowed or weakened.

## Decisions
1. A controller never replaces the server of a Mac that has Conduit.app; it joins the older one. Default taken, open to the owner.
2. Clean-install smoke uses the macOS runner. A real Mac check needs explicit approval and covers desktop refusal and attach.
3. The macOS runner job runs on pull requests that touch the listed paths.
4. Intel comes later, when there is a machine to test on.

## Order of work
`src/network/machine-platform.ts` and its test are split out of T1.5 and come first, with T2.1 as the first caller. The rest of T1.5, and T1.6, wait for Slice 5 of the linked-machines plan. This branch doesn't merge before they are done: an unfinished links file would treat a Mac record as corrupt.

## Self-review and handoff
Coverage, placeholders, signatures, placement, callers, producer/consumer: checked. `machinePlatformOf` has its first caller in its own task (T1.5). SLICES 3 · TASKS 14 (T3.3 conditional) · SURFACES 0 new screens · CLAIMS `link-protocol.ts`, `link-file.ts`, `link-manager.ts`, `CHANGELOG.md`
