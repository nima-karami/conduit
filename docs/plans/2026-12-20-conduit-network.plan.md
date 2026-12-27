# Conduit Network implementation plan

**Spec** [2026-12-20 Conduit Network](../specs/archive/2026-12-20-conduit-network.md)
**Tier** FULL. The network adds independent trust, storage, Engine and browser boundaries with explicit integration points.

## Architecture

Start with a disposable trust spike. Keep one authoritative bare Git Library on the Server. Put control-plane state and durable mail in SQLite, WebSocket routing in Aedes, and content authentication and encryption at the peers through jose. Ship the browser Client as a separate static artifact with its own trusted origin. The existing Conduit daemon, policy, session runtime and per-session MCP remain the Engine.

```text
offline root -> signed roster/checkpoint -> independently bootstrapped peers
approval Client -> exact reviewed candidate + signature -> Library verifier
  -> immutable Git objects + approved-head CAS -> revision notice
  -> Engine verifier -> read-only mirror -> MCP reads / profile materialization
browser or lead -> signed encrypted command -> Server MQTT relay
  -> target Engine policy -> existing session and terminal runtime
worker outbox -> ciphertext Server mailbox -> recipient durable inbox -> receipt
```

The current Engine seams are `createServices` in `server/services.ts`, `createMcp` in `server/mcp/index.ts`, existing drive/view paths in `server/network/drive.ts` and `server/network/view-relay.ts`, and `createLibraryServer` in `server/library/service.ts`. Preserve native attach and local size ownership, and retain existing pairwise and local MCP behavior when network enrollment is disabled. The spec makes no claims about a currently running network. The existing root Vitest configuration discovers tests under `test/unit/`, and root compilation includes `server/`. The standalone browser needs its own DOM typecheck and build.

## Global constraints

- Operate on disposable worktree-local fixtures. Use the repository's Node 22.23.2 runner and root npm lock. Use `runGitBin` for all Git subprocesses, a neutral config and bounded time, output and input. Use the existing Biome, TypeScript, esbuild and Vitest tooling, and check runtime pins before running real Engines. Comments explain the reason or cite the controlling spec.
- Run full gates, builds and local E2E serially using the project's recorded gate wrapper, with OS-assigned ports and separate data directories. Use hidden/headless GUI launch and PID-scoped cleanup. Scope key-bearing temporary files to the isolated acceptance workspace.
- Keep root and approval secrets out of Server config, browser fixtures served over HTTP, logs, captures and version control. Use generated ephemeral keys in tests and enable product keys or migrate the live Library only through the authorized owner workflow.
- Keep the approved scope R1–R4. Project remotes and artifact systems supply their own content. Multiple owners, native Client packaging, direct device links, code sync and automatic failover are outside this milestone.

## Contracts and invariants

These signatures are the build contracts. External boundaries use bounded parsing before application dispatch. Opaque IDs use validated UUIDs, hashes use lowercase hex in their algorithm's fixed length, dates are integer UTC milliseconds, and binary payloads use unpadded base64url on JSON surfaces. Reject unknown discriminators, duplicate JSON keys and unknown fields on signed payloads, wrong-context IDs, invalid Unicode, trailing data and oversized inputs. Pin algorithms and key purpose in verifiers. Throttled errors disclose a retry instant and limit without echoing content.

```ts
type Id = string;
type Oid = string; // 64 hex characters, Git SHA-256 object format
type Jws = string; // Compact JWS, ES256
type Jwe = string; // Compact JWE, ECDH-ES with A256GCM
type Role = 'engine' | 'control' | 'approval';
type Failure = {
  code: 'unavailable' | 'unauthorized' | 'invalid' | 'conflict' | 'stale'
    | 'expired' | 'pending' | 'not_found' | 'limit' | 'revoked'
    | 'recovery_required' | 'recipient_key_changed';
  retry: 'never' | 'same_id' | 'fresh_review' | 'local_import' | 'reauthorize';
  limit?: number;
  retryAt?: number;
  requiredVersion?: number;
};
type Result<T> = { ok: true; value: T } | { ok: false; error: Failure };
type Device = {
  id: Id; label: string; roles: readonly Role[]; expiresAt: number;
  identity: JsonWebKey; encryption: JsonWebKey; approval?: JsonWebKey;
};
type Roster = {
  networkId: Id; version: number; issuedAt: number; expiresAt: number;
  devices: readonly Device[]; recoveryEpoch: number;
};
type Checkpoint = {
  networkId: Id; rosterVersion: number; recoveryEpoch: number;
  approved: Oid | null; contentSha256: string; issuedAt: number;
};
type TrustState = { roster: Roster; rosterJws: Jws; checkpoint: Checkpoint };
type TrustFloor = {
  rosterVersion: number; rosterDigest: string; recoveryEpoch: number;
  checkpointRosterVersion: number; checkpointDigest: string;
  checkpoint: Checkpoint; approvalKeys: Readonly<Record<Id, string>>;
};
type TrustBundle = { rosterJws: Jws; checkpointJws?: Jws };
type TrustPin = { networkId: Id; root: JsonWebKey };
type PathChange =
  | { kind: 'put'; path: string; previous: Oid | null; text: string }
  | { kind: 'delete'; path: string; previous: Oid }
  | { kind: 'rename'; from: string; to: string; previous: Oid; text: string };
type FileEntry = { path: string; text: string };
type Candidate = {
  networkId: Id; proposalId: Id; parent: Oid | null; commit: Oid;
  rawCommit: string; contentSha256: string; rosterVersion: number;
  recoveryEpoch: number; entries: readonly FileEntry[];
};
type Approval = {
  networkId: Id; proposalId: Id; decisionId: Id; deviceId: Id;
  parent: Oid | null; commit: Oid; contentSha256: string;
  rosterVersion: number; recoveryEpoch: number;
};
```

**Trust.** Sign roster, checkpoint, challenge proofs, delegations, approvals and endpoint frames with separate protected types. Use separate P-256 keys for identity signing, encryption and approval. Own the root offline using a standalone command that accepts public enrollment material, validates it, and emits public signed files. Explicitly pin the network ID, root and latest trusted bootstrap bundle out of band. Verify exact signatures, times and roles. Persist each successful trust floor before granting operations, reject rollback and same-version equivocation, and compare against the current clock during dispatch and active-channel expiry. Keep historical signed rosters with proof records. Enforce a monotonic recovery epoch on approval signer removal, replacement, or loss of approval authority, and require a checkpoint signed for that epoch before accepting Library history. A normal renewal preserves the previous checkpoint. Persist the last accepted checkpoint and the device-to-approval-key mapping in the floor to detect removals and substitutions across restart. A recovery import can deliberately select the root-authorized revision and discard newer untrusted state, while surfacing the transition. Existing peers may import a newer bundle locally while Server access is degraded. A peer which has never seen a withheld revocation relies on expiry. Root rotation and root-loss recovery require rebootstrap through the offline owner process.

**Approval and Git.** Accept UTF-8 text, regular `100644` files and a normalized relative path hierarchy. Reject symlinks, submodules, absolute paths, dot segments, Windows reserved paths, control characters, case-fold collisions and a file colliding with a directory. Store canonical content as the UTF-8 bytes of the JSON array of `[path,text]` pairs sorted by UTF-8 path bytes. Reject lone surrogates. Hash those bytes with SHA-256. The browser and Engine independently compute Git SHA-256 blob and tree IDs from Git's documented object framing and byte ordering. Verify the raw commit's object ID, tree, exact parent count and parent OID before rendering. Show old and new content from the verified parent and candidate. Keep the displayed candidate immutable until decision. A fresh roster version or changed parent invalidates the prior review. Detached approval JWS binds all `Approval` fields. Proof reads accompany each new commit and historical roster; start with the pinned checkpoint and walk forward one parent at a time. Reject missing proof, forks, duplicate history, rollback and unexpected epochs. A proven head must advance the local verified head, except by explicit root recovery.

For promotion, persist the immutable candidate and approval proof before compare-and-swapping `refs/heads/approved`. Use an immutable `refs/conduit/proofs/<commit>` pointing to a blob containing approval JWS and historical roster JWS. Only commits reachable from the approved head are published. Record a SQLite intent before writing the proof and serialize promotion and trust import in one Server writer. Recheck freshness before CAS. On restart, match intent, proof and head ancestry to finish a committed decision, or keep the old head if CAS never happened. Republish missing revision notices from reconciled state. A rejected or losing intent cannot move the ref. Bind each decision ID to its digest and preserve the result across restart. Never rebase an approved candidate or grant a direct write route to Git. A null checkpoint is empty genesis and cannot authorize unsigned content.

**Key handling.** Use a durable browser store with versioned encrypted private-key envelopes backed by Web Crypto AES-GCM and PBKDF2-SHA-256, with a random 16-byte salt, random 12-byte IV and 600,000 iterations in the v1 envelope. Validate the unlock latency and interoperability in the spike. Keep approval unlock separate from sign-in, import the signing key for one decision, and discard decrypted material and key handles on completion, cancellation, expiry or sign-out. Keep Engine credentials in a per-device protected file provisioned locally with platform-specific access restrictions. Device state directories and storage adapters must also protect queued cleartext needed to re-encrypt reports. Keep owner root key files outside Server and Client deployment artifacts. Borrowed browser keys are generated in memory, with no persistent browser session, route caching or restoration. Bind the borrowed key and request reference out of band by importing/scanning a trusted-device handoff containing the root pin and delegation fingerprint, then verify its signed delegation and current roster locally. Temporary requests expire, cancel or deny idempotently. Reload discards keys and aborts the request where a connection is available. Otherwise a stale request dies by expiry and its delegation cannot be used without the key. A durable control device may grant temporary session control only. Delegations expire at the earliest of 15 minutes, authorizer credential expiry and roster expiry.

**Wire.** Use `POST /v1/challenges`, `POST /v1/sign-ins`, `POST /v1/temporary-requests`, `GET /v1/temporary-requests/:id`, and `DELETE /v1/temporary-requests/:id` for admission. Bind challenge proof to network, nonce, one-use challenge ID, key and Server origin. Consume only on verified proof in one transaction. Use a fresh random, short-lived in-memory bearer for authenticated HTTPS and CONNECT. Check admitted Client origin, deny cookies, wildcard topics and retained packets. Network peers use one outbound MQTT WebSocket at `/v1/relay`. Use QoS 1 live routing with explicit application receipts for durable reports. Limit broker queues and disable offline queuing for terminal/control traffic. Check authorization at publish, subscribe, operation dispatch and active connection expiry. The broker admits publish to `v1/<networkId>/to/<deviceId>` only for eligible recipients, subscribe only to the exact device inbox, and publish Server-generated metadata to `v1/<networkId>/notices/<deviceId>` from the Server alone. The Server can observe routing IDs, times and other bounded directory metadata. The receiving peer verifies the inner JWS under the current roster/delegation and rejects wrong sender, recipient, network, purpose, epoch or replay before performing work. Bind live messages to an attested connection generation, monotonically increasing sequence and bounded time. Durable retries reuse logical operation IDs with a fresh envelope when needed. Authenticate role per purpose, including Engine orchestration versus browser control.

```ts
type Purpose = 'launch' | 'launch-status' | 'attach' | 'terminal'
  | 'take-control' | 'resize' | 'input' | 'detach' | 'stop'
  | 'message' | 'report' | 'report-receipt' | 'operation-result';
type EnvelopeHeader = {
  networkId: Id; from: Id; to: Id; purpose: Purpose; id: Id;
  epoch: Id; sequence: number; issuedAt: number; expiresAt: number;
};
type SessionRef = { engineId: Id; sessionId: Id };
type Launch = {
  id: Id; target: Id; harness: 'claude' | 'codex'; workspaceId: Id;
  parent?: SessionRef; brief?: string; projectRef?: { remote: string; ref: string };
};
type LaunchState = { id: Id; status: 'starting' | 'unknown' | 'started' | 'failed';
  session?: SessionRef; failure?: Failure };
type TerminalEvent =
  | { kind: 'snapshot'; final: boolean; attach: Id; seq: number; columns: number; rows: number; output: string }
  | { kind: 'output'; attach: Id; seq: number; output: string }
  | { kind: 'control'; seq: number; attach: Id; generation: number; controller: Id | null }
  | { kind: 'closed'; seq: number; attach: Id; failure?: Failure };
type ReportRoute = { id: Id; requestId: Id; source: SessionRef;
  requester: SessionRef; recipientDeviceId: Id; recipientKeyId: string };
type Receipt = { id: Id; routeDigest: string; recipientDeviceId: Id };
type DirectoryEntry = {
  engineId: Id; label: string; os: 'linux' | 'darwin' | 'win32';
  harnesses: readonly Launch['harness'][];
  workspaces: readonly { id: Id; label: string; harnesses: readonly Launch['harness'][] }[];
  lastSeenAt: number; verified: Oid | null; applied: Oid | null;
  sync: readonly { harness: Launch['harness']; state:
    'configured' | 'skipped' | 'applying' | 'applied' | 'conflicting' | 'stale';
    targetLabel?: string; failure?: Failure }[];
  sessions: readonly { ref: SessionRef; parent?: SessionRef; label: string;
    harness: Launch['harness']; state: 'starting' | 'running' | 'ended';
    startRevision: Oid | null; effective: 'next_launch' | 'live' | 'unknown' }[];
};
```

**Control-plane operations.** Authenticated HTTPS carries directory, trust, Library metadata/content and mailbox operations. Register `GET /v1/directory`, `PUT /v1/directory/self` (Engine self heartbeat), `GET /v1/trust`, `PUT /v1/trust` (validated root bundle), `GET /v1/library/head`, `GET /v1/library/commits/:oid` (approved commit and proof), `GET|POST /v1/library/proposals`, `GET /v1/library/proposals/:id` (exact candidate), `POST /v1/library/proposals/:id/decision` (approval JWS or identity-authenticated rejection, both bound to a decision ID and candidate), `GET|POST /v1/friction`, `GET|POST /v1/mailbox` and `POST /v1/mailbox/:id/receipt` (recipient-signed route-bound receipt). `POST /v1/temporary-requests/:id/decision` takes a signed approval or denial from the durable control device. Trust, capabilities and limits apply at every handler. Version operations through the URL and topic. Server notices only trigger a fresh authenticated read or fetch. Use 15-second directory heartbeats and mark offline after 45 seconds, retaining last known rows. Offer opaque workspace handles with display labels. Set initial hard caps of 64 KiB per terminal frame, 256 KiB per content file, 8 MiB per Library revision, 64 KiB per brief/message/friction entry and 1 MiB per report. Start with 1,000 pending entries or 64 MiB for each durable queue, whichever comes first. Bound streamed requests before allocation. Retain unacknowledged accepted reports and reject overflow explicitly.

**Engine state.** Reserve launch by requester identity and operation ID, digest payload, and persist the intended local session ID before spawning. Reconcile against the existing local session and runtime registry on retry or restart. If spawn outcome remains uncertain, report pending and reserve the ID to prevent a second launch. Apply real local capability and workspace restrictions independently. Validate an optional project ref in the already authorized workspace using local project credentials. An attach has a fresh ID and initial sequenced snapshot followed by ordered output. On a gap, discard the attach and get a fresh snapshot. Serialize control grants in the Engine. Input and resize carry the granted generation and attach ID. Revalidate local policy and tenancy on attach and grant. Keep existing local sizing semantics and expose observer state; reconnect never replays input.

**Durable application records.** SQLite tables have unique keys for operation plus principal, record hashes and idempotent transitions. Use transactions for receive-before-ack and store intent-before-side-effect. Proposal and friction deliveries use their existing operation ID when an Engine reconnects. Reports carry the routing envelope and ciphertext, and a signed recipient receipt identifies the exact route. Sender retains a protected copy until final delivery. An absent, disconnected or offline requester keeps its destination. An authenticated Ended/Deleted state permits a route to an enrolled owner's durable control inbox; a Server hint alone cannot trigger rerouting. Persist recipient/key binding with each route, show key rotation and pending re-encryption, and deduplicate by report ID on receipt. Owner inbox stores ciphertext durably in its origin before acknowledging and admits only the intended owner control key. If no authorized owner route or verified retirement evidence exists, keep the report unresolved and show why.

**Materialization.** Store verified and applied heads separately. Stage and validate the complete approved snapshot. Expose only a finalized read-only mirror. Materialize typed entries for instruction blocks, managed files, JSON/TOML keys and identified list entries for permissions, hooks and MCP registrations. Reject paths outside configured roots or through symlinks. Resolve machine paths locally. Record ownership by profile, target and managed selector with prior value, last applied value, expected file state and applied revision. Remove the owned contribution on deletion, preserving unrelated content and detecting drift inside owned portions. Validate all planned changes, journal before changes, use guarded sibling-file replacement and revalidate existing state before each write, and use bounded Windows sharing retries. On interrupted or conflicting application retain the last complete applied marker, report the affected target and block new network launches until recovered. Record the applied revision on successful launch. For effective settings report next launch, confirmed live, or unknown according to adapter evidence.

## Producer and consumer scan

| Behavior | Producer | Consumer and affected side |
| --- | --- | --- |
| Trust floor, admission and enrollment | Offline tool, trusted device, Server challenge | Server broker/API and peer verifiers all change |
| Directory and availability | Engine heartbeat, local session/runtime and sync status | Server directory, Client and lead MCP all change |
| Terminal/controller and launch | Client and lead MCP produce commands; Engine produces snapshots, grants, outcomes | Existing daemon/session services and Client/lead adapters change together |
| Worker messaging and reports | Engine MCP, worker outbox and recipient receipt | Server mailbox, requester and owner inbox change together |
| Project Git ref | Existing configured project remote | Engine resolves a supplied ref through existing project access. The remote's protocol and producer stay outside scope because the Engine performs the existing Git read. |
| Proposal, friction and review | Engine MCP and owner draft | Server queues/stores, Client review/friction and Engine retry status |
| Approved content | Client proof and Server Git promotion | Client reads and Engine verification/materialization |
| Managed settings | Engine mirror and materialization | Real Claude Code/Codex profiles and Client sync detail. Harness binaries continue to consume native settings files through their existing configuration interface. |
| Bootstrap and deployment | Offline provisioner and packaged services | Server, Engine and separately distributed Client all have explicit entry points |

## File map and slices

Each slice lists its placement contract in **Files**. Paths marked existing are modified. All other paths are created by the slice that lists them. `test/unit/conduit-network-*.test.ts` files use the root Vitest runner. Start each behavior task with the named regression and observe its failure before wiring the behavior. Visual reference creation and packaging have artifact checks instead. Shared entry files are assigned to a single integration owner. If a later slice needs to extend an earlier claimed file, the same integration owner applies that delta after the earlier commit.

### Slice 1 · Reversible trust spike

**Parallel groups** G1: T1.2 · G2: T1.3 · Serial: T1.1, T1.4. T1.1 provisions the root lock before G1/G2.
**Claims** `package.json`, `package-lock.json`, `.fallowrc.json`, `network/tsconfig.json`, `THIRD_PARTY_NOTICES.txt`.
**Check** `npm run verify:network:trust`, including an actual scratch Git repository and browser Web Crypto interoperability probe. The later slices depend on this check.

- **T1.1** Own root manifest, lock, analysis entry and TypeScript solution setup. **Files** existing `package.json`, `package-lock.json`, `.fallowrc.json`; new `network/shared/contracts.ts`, `network/tsconfig.json`, `tools/network-gate.mjs`. Add project-local jose first. One owner adds Aedes, MQTT.js, WebSocket adapter, CodeMirror and any validated parser dependencies to the same lock in their consuming slices. Fallow additions register actual entry points only. `node tools/network-gate.mjs <trust|library|server|engine|client>` runs component path Biome checks, component typechecking and explicit Vitest files. Register each command when its first tests exist. Component scripts take the form `verify:network:<component>`.
- **T1.2** Establish signed trust and encrypted key storage. **Files** `network/shared/trust.ts`, `network/client/key-store.ts`, `network/trust/offline.ts`, `network/trust/root.ts`, `test/unit/conduit-network-trust.test.ts`. Produce `importTrust(pin: TrustPin, floor: TrustFloor | null, bundle: TrustBundle, now: number): Promise<Result<{ state: TrustState; floor: TrustFloor }>>`; `unlockApproval(store: IDBDatabase, deviceId: Id, passphrase: string): Promise<Result<CryptoKey>>`. Consume both immediately in trust tests. Keep root creation and unlock in root.ts so CommonJS consumers can import them without running the CLI. Provide `init --output FILE` for encrypted root generation. Read passphrases through stdin. Implement the offline CLI with explicit `roster` and `checkpoint` subcommands, each requiring `--root-key`, `--input`, `--output`. Exercise monotonic floors, expired credentials, signer replacement, missing recovery checkpoint, bad unlock and protected type/role mismatch. Keep the offline command out of hosted artifacts.
- **T1.3** Establish byte-exact Git verification. **Files** `network/shared/revision.ts`, `test/unit/conduit-network-revision.test.ts`. Produce `verifyCandidate(candidate: Candidate): Promise<Result<Candidate>>`; `verifyApproval(state: TrustState, candidate: Candidate, approvalJws: Jws, now: number): Promise<Result<Approval>>`. Consume these immediately in tests. Compare browser-compatible verification against real Git SHA-256 commit/tree creation for empty, nested and non-ASCII trees. The isomorphic-git 1.45.14 public declarations lack object-format and SHA-256 selection. Use native Git through `runGitBin` for repository writes and adapt only the applicable MIT-licensed object framing and tree-ordering code from upstream in `network/shared/revision.ts`. Adapt tree ordering to Git byte order and use 32-byte object IDs. [GitObject.js](https://github.com/isomorphic-git/isomorphic-git/blob/v1.45.14/src/models/GitObject.js), [GitTree.js](https://github.com/isomorphic-git/isomorphic-git/blob/v1.45.14/src/models/GitTree.js) Record files, tag and MIT attribution in `THIRD_PARTY_NOTICES.txt` during the serial join. Assert path and mode rejection, same-tree/different-commit refusal, changed parent/content, and proof for a different candidate rejection.
- **T1.4** Record executable interoperability and cleanup. **Files** `tools/network-trust-probe.mjs`, `test/unit/conduit-network-trust-probe.test.ts`, existing `THIRD_PARTY_NOTICES.txt`. Consume `importTrust(pin: TrustPin, floor: TrustFloor | null, bundle: TrustBundle, now: number): Promise<Result<{ state: TrustState; floor: TrustFloor }>>`; `verifyCandidate(candidate: Candidate): Promise<Result<Candidate>>`; `verifyApproval(state: TrustState, candidate: Candidate, approvalJws: Jws, now: number): Promise<Result<Approval>>`. `node tools/network-trust-probe.mjs --scratch <fixture-dir>` produces a sanitized pass/fail matrix and tears down generated keys and processes. Exercise signing in headless browser secure context, verifying in Node, verifying a detached proof before any ref update, forged/expired material refusal and late recovery import. Validate jose algorithm compatibility and the key-store work factor on the allowed desktop and phone baseline. If format, runtime, key protection or cross-runtime signing fails, stop integration and record the measured failure for the architecture critic before changing the contract.

### Slice 2 · Server-held Library

**Parallel groups** Serial: T2.1, T2.2.
**Check** `npm run verify:network:library` proves two concurrent approvals advance the head once, crash recovery preserves proof/history, and friction leaves the head intact.

- **T2.1** **Files** `network/server/library-git.ts`, `test/unit/conduit-network-library-git.test.ts`. Produce `prepareCandidate(input: { networkId: Id; proposalId: Id; parent: Oid | null; rosterVersion: number; recoveryEpoch: number; changes: readonly PathChange[] }): Promise<Result<Candidate>>` on a private bare-repository adapter. `readRevision(commit: Oid): Promise<Result<{ candidate: Candidate; proof: Jws; roster: Jws }>>`; `promote(candidate: Candidate, proof: Jws, roster: Jws): Promise<Result<Oid>>`. Consume `verifyCandidate(candidate: Candidate): Promise<Result<Candidate>>` in prepare and promotion. Test deterministic candidate preview, compare-and-swap, unpublished objects and restart between proof write and CAS.
- **T2.2** **Files** `network/server/database.ts`, `network/server/library-service.ts`, `test/unit/conduit-network-library-service.test.ts`. Produce `decide(proposalId: Id, decision: { id: Id; kind: 'reject'; deviceId: Id } | { id: Id; kind: 'approve'; proof: Jws }, now: number): Promise<Result<{ status: 'approved' | 'rejected'; head: Oid | null }>>`. Consume `prepareCandidate(input: { networkId: Id; proposalId: Id; parent: Oid | null; rosterVersion: number; recoveryEpoch: number; changes: readonly PathChange[] }): Promise<Result<Candidate>>`; `promote(candidate: Candidate, proof: Jws, roster: Jws): Promise<Result<Oid>>`; `verifyApproval(state: TrustState, candidate: Candidate, approvalJws: Jws, now: number): Promise<Result<Approval>>`. Node SQLite transactions and schema migrations own proposal, friction and intent records. Test duplicate and changed IDs, unauthorized decisions, stale concurrent proposals, restart after CAS and failed/stale decisions that preserve the ref. Use injected termination points for persistence tests and drive operations on a real file-backed database.

### Slice 3 · Admission, WebSocket relay and mailbox

**Parallel groups** G3: T3.1 · G4: T3.2 · Serial: T3.3.
**Claims** `network/shared/wire.ts`, `network/server/main.ts`, `tools/build-network.mjs`. The T1.1 owner serializes manifest/lock changes before G3/G4.
**Check** `npm run verify:network:server` with real Aedes and MQTT.js peers. Confirm ACL denial, read-only relay observations, expiring transport and report recovery.

- **T3.1** **Files** `network/shared/wire.ts`, `network/server/auth.ts`, `test/unit/conduit-network-auth.test.ts`. Produce `seal(header: EnvelopeHeader, payload: unknown, sign: CryptoKey, encrypt: CryptoKey): Promise<Jwe>`; `open(input: Jwe, expected: { networkId: Id; to: Id; purpose: Purpose; now: number }, key: CryptoKey, trust: TrustState): Promise<Result<{ header: EnvelopeHeader; payload: unknown }>>`; `admit(token: string, now: number): Result<{ deviceId: Id; roles: readonly Role[]; expiresAt: number; temporary: boolean }>`. Consume `importTrust(pin: TrustPin, floor: TrustFloor | null, bundle: TrustBundle, now: number): Promise<Result<{ state: TrustState; floor: TrustFloor }>>`. Define schema-level discriminated request/response validation from the wire section, including verified borrowed delegation lookup before peer payload dispatch. Test single-use challenges, wrong origins, wrong-key delegation, token invalidation and signed-but-wrong-purpose payloads.
- **T3.2** **Files** `network/server/mailbox.ts`, `test/unit/conduit-network-mailbox.test.ts`. Produce `enqueueReport(route: ReportRoute, ciphertext: Jwe): Result<{ id: Id; status: 'pending' | 'received' }>`; `acknowledgeReport(receipt: Receipt, proof: Jws): Promise<Result<{ id: Id; status: 'received' }>>`. Test duplicate IDs, spoofed receipts, interrupted insert, restart, capacity and reroute authorization.
- **T3.3** **Files** `network/server/main.ts`, `network/server/relay.ts`, `network/server/directory.ts`, `tools/build-network.mjs`, `test/unit/conduit-network-relay.test.ts`. Serial composition owns SQLite route wiring, trust stream, HTTPS/WS admission and shutdown. Consumes `admit(token: string, now: number): Result<{ deviceId: Id; roles: readonly Role[]; expiresAt: number; temporary: boolean }>`; `enqueueReport(route: ReportRoute, ciphertext: Jwe): Result<{ id: Id; status: 'pending' | 'received' }>`; `acknowledgeReport(receipt: Receipt, proof: Jws): Promise<Result<{ id: Id; status: 'received' }>>`. Confirm each endpoint's role check, anonymous and wildcard refusals, revocation closure, opaque payload routing, replay rejection at the receiving peer, last-seen data and bounded offline startup. The root `build:network:server` script bundles the Node service using `node tools/build-network.mjs server --out <dir>`. Main entry reads `--config <file>` and emits bound port and structured health status without payloads or credentials.

### Slice 4 · Existing Engine control and live attach

**Parallel groups** Serial: T4.1, T4.2.
**Claims** `server/services.ts`, `esbuild.mjs`.
**Check** `npm run verify:network:engine` plus an existing-Engine-backed attach fixture.

- **T4.1** **Files** `server/network/cloud-peer.ts`, `server/network/cloud-terminal.ts`, `test/unit/conduit-network-engine-terminal.test.ts`. Produce `connectCloudPeer(configFile: string, port: CloudEnginePort): Promise<Result<{ close(): Promise<void> }>>` with `CloudEnginePort` owned in `cloud-peer.ts`. Its methods are `directory(): Promise<DirectoryEntry>`, `attach(ref: SessionRef, deviceId: Id, emit: (event: TerminalEvent) => void): Promise<Result<{ attach: Id }>>`, and `dispatch(header: EnvelopeHeader, payload: unknown): Promise<Result<unknown>>`. Validate payload on dispatch, bridge native snapshot/output and size/input ownership. Test snapshot ordering, loss recovery, current controller check, permission denial, stale-generation refusal and detach cleanup.
- **T4.2** **Files** existing `server/services.ts`, `esbuild.mjs`; new `server/network/cloud-launch.ts`, `test/unit/conduit-network-engine-launch.test.ts`. Produce `launch(requester: Id, request: Launch): Promise<Result<LaunchState>>` and `launchStatus(requester: Id, id: Id): Result<LaunchState>`; consume `connectCloudPeer(configFile: string, port: CloudEnginePort): Promise<Result<{ close(): Promise<void> }>>` in `createServices`. Wire optional enrollment config and daemon start/close without changing the local service call signatures. Reuse daemon session create, open, stop and runtime services, and observe the native C2 policy. Bundle the network peer only through the existing Engine build. Test reservation and exact ID across interruption, unknown outcome, denied project/harness, and legacy local session lifecycle. Confirm both a local view and a network view share one terminal geometry.

### Slice 5 · Verified Library mirror and owned configuration

**Parallel groups** G5: T5.1 · G6: T5.2 · Serial: T5.3.
**Claims** `server/services.ts` via its T4.2 integration owner.
**Check** `npm run verify:network:engine` with disposable Claude and Codex profiles, including removal and write recovery.

- **T5.1** **Files** `server/library/verified-mirror.ts`, `test/unit/conduit-network-engine-mirror.test.ts`. Produce `syncMirror(head: Oid, trust: TrustState): Promise<Result<{ revision: Oid; root: string }>>` on an Engine-local mirror configured with a read-only Server history port. Test full-chain verification, offline last-verified reads, rollback and equivocation, rejected old recovery and durable active-head switch after verification.
- **T5.2** **Files** `server/library/materializer.ts`, `server/library/harness-settings.ts`, `test/unit/conduit-network-engine-materialize.test.ts`. Produce `applyRevision(input: { revision: Oid; root: string }): Promise<Result<{ revision: Oid; status: DirectoryEntry['sync'] }>>` on a profile-scoped materializer. Reuse atomic writes, JSON path edits and Codex scoped TOML edits. Test keys, list entries, block, file, hook and registration deletion; unrelated edit preservation; invalid configuration or symlink refusal; concurrent managed edit conflict; restart mid-write; Windows sharing error with a deterministic injected adapter.
- **T5.3** **Files** existing `server/services.ts`; new `test/unit/conduit-network-engine-sync.test.ts`. Consume `syncMirror(head: Oid, trust: TrustState): Promise<Result<{ revision: Oid; root: string }>>` and `applyRevision(input: { revision: Oid; root: string }): Promise<Result<{ revision: Oid; status: DirectoryEntry['sync'] }>>`. Use the existing Library reader against the active verified tree, and connect notification/reconnect fetching, MCP reads, materialization health, directory telemetry and network launch barrier. Test no materialization from proposals or friction, sync conflict surfaced to directory and launch using a recorded start revision.

### Slice 6 · Delegation and durable Engine outbox

**Parallel groups** Serial: T6.1, T6.2.
**Claims** `server/mcp/index.ts`, `src/conduit-mcp/tool-policy.ts`, `src/contracts/library.ts`, `server/services.ts` via its integration owner.
**Check** `npm run verify:network:engine` with launch and report restart/reconnect tests, plus local MCP parity.

- **T6.1** **Files** `server/network/cloud-outbox.ts`, `server/network/cloud-orchestration.ts`, `test/unit/conduit-network-engine-outbox.test.ts`. Produce `queueSubmission(kind: 'proposal' | 'friction' | 'report', id: Id, data: unknown): Result<{ id: Id; state: 'queued' | 'recorded' }>` and `retryDelivery(id: Id): Promise<Result<{ id: Id; state: 'queued' | 'recorded' }>>` on the Engine's local durable store. Expose safe states for waiting, key changed and received. Exercise server restart before receipt, recipient restart after recording before acknowledgment, retry with unchanged ID, unauthorized owner reroute, and protected outbox retention. Derive worker and parent identity from Engine session records.
- **T6.2** **Files** existing `server/mcp/index.ts`, `src/conduit-mcp/tool-policy.ts`, `src/contracts/library.ts`, `server/services.ts`; new `server/mcp/cloud-tools.ts`, `test/unit/conduit-network-engine-mcp.test.ts`. Consume `queueSubmission(kind: 'proposal' | 'friction' | 'report', id: Id, data: unknown): Result<{ id: Id; state: 'queued' | 'recorded' }>` and `retryDelivery(id: Id): Promise<Result<{ id: Id; state: 'queued' | 'recorded' }>>`. Extend existing `list_machines`, `open_session` and `send_message` dispatch through existing per-session token policy, and register `submit_library_proposal`, `record_friction`, `submit_worker_report` and `report_delivery_status` for allowed roles. Keep local Library browse/read/search contracts and report routing separate from the desktop GUI token. Test unauthorized sessions, local parity, exact repeat, recorded/pending status and visible parent/child projection. Enumerate actual tool-policy consumers before touching the registry; adjust associated exhaustive tool metadata where required through the serial owner, with reviewed placement deviation if a file outside this claim is needed.

### Slice 7 · Independent Client and visual references

**Parallel groups** G7: T7.2 · G8: T7.3 · G9: T7.4 · Serial: T7.1, T7.5.
**Claims** `tools/build-network.mjs` via its T3.3 integration owner, `network/client/main.tsx`, `network/client/client.css`, `network/client/strings.ts`, `network/client/index.html`, `test/e2e/visual/shoot.mjs`; T1.1 owns any lock changes before G7–G9.
**Check** `npm run verify:network:client` and `npm run build:network:client` with headless screenshot and accessibility fixtures.

- **T7.1** **Files** all reference PNG paths in the surface table. First UI task supplies reference images for narrow and wide layouts and failure states using Conduit visual tokens. Treat references as design inputs before rendering product screens. Compare the Client capture to the checked-in reference of the same scene ID.
- **T7.2** **Files** `network/client/devices.tsx`, `network/client/admission.ts`, `test/unit/conduit-network-client-devices.test.tsx`, `storybook/stories/screens/conduit-network-devices.stories.tsx`. Use signature-checked bootstrap, persistent floors, durable sign-in/unlock and ephemeral borrowed requests. Cover temporary denial/cancel/timeout/reload with key discard, privilege restrictions, import and sync recovery guidance, clear sensitive views and focus recovery.
- **T7.3** **Files** `network/client/sessions.tsx`, `network/client/terminal.tsx`, `network/client/reports.tsx`, `test/unit/conduit-network-client-sessions.test.tsx`, `storybook/stories/screens/conduit-network-sessions.stories.tsx`. Consume sequenced `TerminalEvent`, `DirectoryEntry`, `LaunchState`, `ReportRoute` and `Receipt` contracts. Use xterm, avoid opening the keyboard before activation, keep explicit control and stop confirmation, and retain selected session on disconnect. Test tree focus, phone return navigation, no replay, typing lockout on takeaway/reconnect and inbox receipt after browser persistence.
- **T7.4** **Files** `network/client/library.tsx`, `network/client/review.tsx`, `test/unit/conduit-network-client-library.test.tsx`, `storybook/stories/screens/conduit-network-library.stories.tsx`. Consume `verifyCandidate(candidate: Candidate): Promise<Result<Candidate>>` and `unlockApproval(store: IDBDatabase, deviceId: Id, passphrase: string): Promise<Result<CryptoKey>>`. Render verified collection, safe previews, text editor, data-only diff, approval and friction. Test complete diff for rename/delete/settings, failed-save preservation, explicit unlock, context-preserving approval retry, stale requiring a fresh review, and displayed path/content never acting as executable markup.
- **T7.5** **Files** `network/client/main.tsx`, `network/client/client.css`, `network/client/strings.ts`, `network/client/index.html`, existing `tools/build-network.mjs` and `test/e2e/visual/shoot.mjs` via their serial owners. Compose independent three-view app with capabilities and in-place states. Centralize strings and common focus, locale, scheme and announcement behavior. `node tools/build-network.mjs <client|server> --out <dir>` emits separate production artifacts, never private config. Add one visual capture registry for network states to the existing harness, using a hidden standalone browser adapter. Verify keyboard, forced colors, reduced motion, 200% zoom, long labels and RTL. Register stories and capture any config-discovery correction through serial ownership.

### Slice 8 · Deployment, integrated runtime and owner handoff

**Parallel groups** Serial: T8.1, T8.2, T8.3.
**Claims** `CHANGELOG.md`.
**Check** `npm run verify`, all five component gates, named remote regression suites, same-host production-path scenario and two-distinct-machine evidence for R1–R4.

- **T8.1** **Files** `network/deploy/conduit-network.service`, `network/deploy/README.md`, `network/deploy/server.example.json`, `test/unit/conduit-network-deploy.test.ts`. Define a dedicated service identity, bounded shared data paths, persistent SQLite and Git volumes, TLS and origin/cors allowlist, backup/restore of Server state and public trust, and a separate static Client origin with its own trusted distribution and restrictive CSP. Verify startup from the documented configuration and restore the approved head and a pending report. Use local fixtures first. Provision only the single already-authorized cloud project and VM from the ledger when local proof is ready, without adding unrelated resources. Confirm a valid HTTPS/WSS trust path for the independently distributed Client before claiming remote use. Never put Server or approval secrets in the public example.
- **T8.2** **Files** `test/e2e/conduit-cloud-network.e2e.mjs`, `tools/network-runtime-proof.mjs`. `node tools/network-runtime-proof.mjs --mode <same-host|two-machines> --output <run-dir>` runs real Server, isolated Engine profiles and headless Client with unique service IDs. For two machines use the grounded host and private VM procedure with the existing pinned runtime. Keep guest console logs, overlay, seeds and SSH keys in the isolated worktree. Stop the guest and remove all four after QA and before the security gate, retaining only sanitized evidence. Record sanitized process versions, auth/relay observations, applied and start revisions, route states, screenshots and relevant exits. Same-host runs cannot discharge two-machine acceptance. Named remote regressions cover `net-drive`, `net-messaging`, `net-library` and the new scenario via the existing remote runner once supported. Prove worker launch over the production relay, actual report persistence, owner fallback, and no replay on reconnect. Exercise real Claude Code and Codex and physical/qualified iOS Safari and Android Chrome terminal behavior before claiming phone support.
- **T8.3** **Files** existing `CHANGELOG.md`; final artifact `.autoloop/report.md` (lead-owned). Document rollout and explicit migration through a signed candidate, retire legacy writes only after approval and update agent instructions to submit proposals. Exercise cutover on a fixture. Require explicit owner migration before touching live profiles or sources. Report OSS reuse and licenses, verified requirements, remaining gaps, owner decisions and exact sanitized runtime evidence. Send the requested run completion through the lead.

## Surface references

References below use `design/reference/conduit-network/` as their parent. The named files are T7.1 deliverables. Every reference ID is also the capture scene ID. Device-specific copies of these states use the same semantics and are tested at narrow and wide widths.

| Surface and state | Reference file |
| --- | --- |
| Devices first run, signed out and bootstrap loading | `design/reference/conduit-network/devices-sign-in.png` |
| Devices enrolled, partial and filtered empty | `design/reference/conduit-network/devices-list.png` |
| Devices permission, trust expiry, revocation, missing and unreachable | `design/reference/conduit-network/devices-recovery.png` |
| Temporary request, countdown and terminal outcome | `design/reference/conduit-network/devices-temporary.png` |
| Device applying, conflict and retry | `design/reference/conduit-network/devices-sync.png` |
| Enrollment and import pending or failed | `design/reference/conduit-network/devices-import.png` |
| Sessions first run, empty, filtered and loading | `design/reference/conduit-network/sessions-empty.png` |
| Sessions tree populated, partial and offline | `design/reference/conduit-network/sessions-tree.png` |
| Sessions terminal observing, controlling and reconnecting | `design/reference/conduit-network/sessions-terminal.png` |
| Sessions narrow tree and terminal interaction | `design/reference/conduit-network/sessions-phone.png` |
| Session launch/stop progress, pending reconciliation and action error | `design/reference/conduit-network/sessions-action.png` |
| Library first run, populated and partially loading | `design/reference/conduit-network/library-browse.png` |
| Library no results, stale, missing, denied and unavailable | `design/reference/conduit-network/library-recovery.png` |
| Library draft, save, failure and discard confirmation | `design/reference/conduit-network/library-draft.png` |
| Review empty, pending, signing and decision outcome | `design/reference/conduit-network/review-decision.png` |
| Review unlock/submit failure, stale, denied, invalid and missing | `design/reference/conduit-network/review-recovery.png` |
| Reports delayed, received, key changed and retry | `design/reference/conduit-network/reports-delivery.png` |
| Friction and inbox empty, loading, populated and failed | `design/reference/conduit-network/history.png` |
| Queue or payload limit with retained records | `design/reference/conduit-network/limit-reached.png` |

## Scripts

| Candidate | Invocation and purpose |
| --- | --- |
| T1.1 component gate | `node tools/network-gate.mjs <trust\|library\|server\|engine\|client>` validates the named component with the root toolchain. |
| T1.4 trust interoperability | `node tools/network-trust-probe.mjs --scratch <fixture-dir>` provisions disposable keys, Git and browser probe and cleans them up. |
| T3.3/T7.5 distribution | `node tools/build-network.mjs <client\|server> --out <dir>` builds the standalone artifact from the root lock. |
| T8.2 runtime proof | `node tools/network-runtime-proof.mjs --mode <same-host\|two-machines> --output <run-dir>` owns fixture setup, evidence and PID-scoped cleanup. |

## Verification and integration

| Criteria | Required proof |
| --- | --- |
| R1 | S5 verifies independent history, fixture ownership and removal. S8 shows matching Engine revisions and real Claude/Codex consuming approved additions and removals with unrelated data preserved. |
| R2 and access | S3 enforces role and lifetime admission. S4 demonstrates native terminal ownership. S7 drives touch and keyboard, temporary isolation, observer and recovery. S8 drives input and reconnection with two Engines. |
| R3 | S4 reserves one native launch. S6 exercises durable messaging, outboxes and receipt ordering. S7 exposes reports. S8 proves real worker parentage, project ref, interrupted retry and orphan report retrieval. |
| R4 and trust | S1 verifies bootstrap, revocation and exact signing. S2 exercises head CAS and restart. S5 rejects invalid history. S7 drives proposal, rejection, signing, friction and borrowed denial. S8 proves the resulting signed history independently at both Engines. |

Run affected component gates on every slice and the repository gate on each integration, using the documented serialized runner. Record exit code and exact tree. capture sanitized test and runtime artifacts. Run architecture critic before implementation proceeds, then independent code review on the final diff and runtime QA on the same committed SHA. Integrate locally in dependency order, one reviewed change at a time. Re-run the full gate, compare gate definitions and test baseline for weakening, and advance only on green. Reschedule component boundaries only if the corrective change preserves approved decisions. Record placement or contract deviations and have their reviewed result checked again. Device/browser environments unavailable to the test operator are a release evidence gap, even when automated emulation passes.

## Decisions needed

- [normal] This plan uses native Git SHA-256 object format and independent Web Crypto object verification. The trust spike must confirm supported Git and browser interoperability before committing product storage.
- [normal] Per-queue and payload defaults are engineering bounds pending fixture measurement. Record changed defaults and update their UI disclosures together.
- [normal] The spec has no reviewed image references. S7 starts with checked-in references derived from the approved state catalog and Conduit palette and compares every scene before integration.

## Architecture review decisions

These refinements govern the named tasks and their regression tests.

- T1.1 owns the shared trust through approval types in `network/shared/contracts.ts` before G1 and G2. G1 owns signed trust validation and G2 independently uses jose for approval verification against that typed state. Native Git commit identity is the revision used by history, recovery checkpoints and compare-and-swap. Verifying the object graph binds reviewed bytes to that identity even when a compromised store serves a valid signed digest alongside a different Git tree.
- T4.2 also owns `server/runtime/size-owner.ts` and `src/contracts/terminal-size.ts`. In enrolled mode the existing Engine arbiter is the sole authority. Add a cloud viewer identified by device and attach. Each change of viewer increments a grant generation and invalidates pending resizes. Gate desktop, pairwise and cloud input at applyHumanInput with the initiating viewer and check resize against the same grant. Preserve the existing native explicit claim as takeover. Cloud commands must also match the generation. Disconnect releases the grant. Keep unenrolled behavior unchanged. Test desktop to cloud to link takeover, stale frames and simultaneous claims.
- T4.1 sends a bounded snapshot of the current screen and up to 256 KiB of complete preceding lines. Use ordered chunks under the frame cap with a final marker and one per-attach sequence across snapshot, output, control and close. Buffer live events while capturing, cap pending events at 1 MiB and reset on overflow or a gap. Enable input only after the complete snapshot and current grant. The Engine rejects an old grant even if revocation notice is lost. Test multi-frame output, gaps and delayed control.
- T5.3 owns the profile lock used by T4.2. Acquire affected profiles in stable path order before any managed write, hold through the applied marker and block readers during failed recovery. Launch takes a read lease before selecting the applied revision, covering preparation and spawn until the harness signals readiness. If readiness cannot be established, retain the lease through exit or use an immutable revision-specific profile. Persist the launch revision and unresolved leases so restart reconciles live sessions before writing. Never infer readiness from elapsed time. Test a paused launch racing a two-profile update and interrupted recovery.
- T5.3 also owns `server/library/service.ts`. Build a separate immutable reader and index from the complete verified directory for each revision, then atomically swap the active reader after indexing. Every MCP call captures its reader once. Retire old directories after readers drain. No legacy source merge after cutover. Test delayed reads across a switch. Configuration determines configured/skipped, verifier and connectivity determine stale, journal determines applying/conflict, and only the applied marker determines applied.
- T6.1 persists the requester Engine's signed retirement record keyed by network, Engine, session and launch incarnation on terminal end or before deletion forgets runtime identity. T6.2 connects those callbacks in services.ts. Reconcile tracked requesters against the authoritative restored registry on startup. Retain tombstones across restart and republish through T3.3 authenticated PUT/GET /v1/retirements/:id. Workers verify the requester signature and matching incarnation before owner fallback. Offline absence alone never retires a session. Serialize inbox receipt and retirement on the requester. A receipt committed first wins and is replayed, otherwise return retirement evidence and reject later delivery. Include acknowledged report IDs in the signed record. T3.2 route transitions compare-and-swap on report and recipient. Test both orders, offline deletion and restart.
- T7.1 owns `network/client/connection.ts` before the three UI groups. Provide one authenticated connection, reconnect and subscription owner with a monotonically increasing generation. Sign-out, expiry and revocation abort requests, drop references, clear views and reject late callbacks. T7.3 stores durable pending launch IDs and destinations in IndexedDB before sending, queries the same target after reload and clears on confirmed outcome. Borrowed attempts stay in memory only. Test navigation, reload and stale responses.

### S6 integration amendment

T6.2 also owns these joins. The host in `src/conduit-mcp/host.ts` retains caller policy, tool selection, token revalidation and inbox addressing. Its narrow `src/conduit-mcp/cloud-port.ts` contract keeps transport and SQLite out of the MCP host. The adapter in `server/mcp/cloud-tools.ts` validates tool payloads. Only the Engine may convert a wire UUID to a native session ID before inbox delivery. `server/network/cloud-engine.ts` owns that conversion, runtime retirement, worker ownership and the orchestration lifecycle. `server/network/cloud-peer.ts` carries the locally chosen fallback owner ID. `network/shared/report.ts` supplies one receipt and route format to the browser and Engine. The Server checks the same digest in `network/server/mailbox.ts`. Bind both signing and encryption thumbprints to the route so a later key cannot acknowledge an earlier delivery. Cover these boundaries in the independent S6 re-review.

The S6 launch request in `network/shared/contracts.ts` pairs the requester reference with a runtime incarnation. `server/network/cloud-launch.ts` validates the pair and persists it with the existing idempotency record. A new launch of the same terminal has a distinct requester identity. A retirement lists only unconfirmed receipts, since confirmed receipts already prevent rerouting. Rotation can renew the signature on an identical retirement. Type-only imports use NetworkResult and NetworkDirectoryEntry to avoid ambiguous exports across the MCP and network boundaries.

### S7 integration amendment

The Client owns the session lifecycle in `network/client/connection.ts` and the connection labels and navigation in `strings.ts`. Keep screen-specific copy alongside its controls. The adapter exports the existing origin-restricted request and temporary-response validator from `network/shared/peer.ts` and `wire.ts`. Transport errors remain distinct from authorization failures. The session expiry clock runs independently of retries. View-specific styles live in `library.css` and `sessions.css`. The Library uses `history.ts` for verification and `offline-library.tsx` for locally unlocked reads of the last verified snapshot. Unit coverage includes `test/unit/conduit-network-client-{connection,devices,offline}.*`. Register the Client, pinned CodeMirror dependencies, focused tests and build entries in the package manifest, lockfile, notices, Fallow, TypeScript and gate configuration. The Storybook viewport is registered in `storybook/preview.tsx`. The standalone visual adapter runs from `test/e2e/visual/shoot.mjs` through `conduit-network-scenes.mjs` and `conduit-network-capture.mjs` with the nineteen named reference states.

### S8 integration amendment

T8.1 owns the nginx proxy template alongside the service, the POSIX enrollment utility in `tools/network-enroll-engine.mjs`, its enrollment test, and the deployment suite registration in package.json and tools/network-gate.mjs. T8.2 owns test/e2e/net-helpers.mjs for isolated native fixture overrides. Separate the native Engine endpoint in tools/network-engine-fixture.mjs and the Library, orchestration, owner and temporary browser checks in tools/network-{library,orchestration,owner,temporary}-proof.mjs. Keep the environment, provisioning, browser and teardown in the runtime proof. T8.3 owns migration and proof instructions in the deployment guide. The S7 reconnect regression also covers the shared replay guard in network/shared/wire.ts and the peer integration test.
