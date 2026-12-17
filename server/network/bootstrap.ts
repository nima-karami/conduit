import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import pinsJson from '../../build/runtime-pins.json';
import { SHIM_LEAF } from '../../src/conduit-mcp/install-entries';
import { HC_PINNED_VERSION } from '../../src/contracts/hc';
import { LINK_PROTOCOL } from '../../src/contracts/link-protocol';
import type { MachineMeta } from '../../src/contracts/machines';
import type { BootstrapResult, BootstrapSummary, SshEndpoint } from '../../src/contracts/ssh-link';
import { planInstall } from '../../src/network/install-plan';
import { type MachinePlatform, machinePlatformOf } from '../../src/network/machine-platform';
import {
  copyNodeIntoShimCommand,
  downloadCommand,
  ensureCommand,
  familyProbeCommand,
  finalizeCommand,
  type PinFile,
  type ProbeResult,
  parseFamily,
  parseProbe,
  parseResultLine,
  probeCommand,
  type RemoteCommand,
  receiveFileCommand,
  receiveTreeCommand,
  type ShellFamily,
  startMethodOf,
} from '../../src/network/remote-scripts';
import { manifestOf, packTree, type TreeFile } from '../../src/network/tar-pack';
import { runtimeBinaryName } from '../../src/runtime-binary';
import { CURRENT_SHIM_GENERATION, shimDirName } from '../runtime-dir/prepare';
import { sha256Of } from './sha256';
import type { SshExecOptions, SshExecResult } from './ssh-exec';

// The bootstrap is the controller's side of the install (spec 4.2.2-4.2.4, plan Architecture).
// Every remote step is a fixed script from remote-scripts.ts; nothing here builds a shell line.

/** A's own runtime, by path. The bootstrap only reads these; the server finds them at startup. */
export interface LocalRuntime {
  /** A's node binary, pushed when B cannot fetch its own. Null when this build has none. */
  nodeExe: string | null;
  /** A's server bundle: the directory that holds main.js. */
  serverDir: string;
  /** A's conduit-hc, pushed when B cannot fetch its own. */
  hcExe: string;
  /** A's MCP shim: the one file pushed into the shim dir (its node is copied on B). */
  shimFile: string;
}

/** One archive or file pin, as build/runtime-pins.json has it. */
export interface PinEntry {
  url: string;
  sha256: string;
  /** An archive pin's extracted binary; a push verifies against it (spec 5.5). Absent: no push. */
  binSha256?: string;
  archive?: string;
  stripComponents?: number;
  rename?: Record<string, string>;
}

export type PinKey = MachinePlatform['pin'];
export type PinSet = Record<PinKey, { node: PinEntry; hc: PinEntry }>;

export interface BootstrapperOptions {
  local: {
    version: string;
    linkMajor: number;
    /** 'other' is any platform this build cannot push to; no remote is its match. */
    platform: 'linux' | 'win32' | 'other';
    arch: 'x64' | 'other';
  };
  runtime: LocalRuntime;
  ssh: Pick<SshExecOptions, 'sshPath' | 'sshArgsPrefix' | 'controlDir'>;
  /** CONDUIT_E2E_NO_DOWNLOAD (e2e only): skip the remote download and always push. */
  noDownload: boolean;
  /** The pins; the build's own by default. A test passes pins whose bytes it holds. */
  pins?: PinSet;
  exec: (o: SshExecOptions) => Promise<SshExecResult>;
}

export type BootstrapError = Extract<BootstrapResult, { ok: false }>['error'];
export type BootstrapOutcome =
  | { ok: true; ssh: SshEndpoint; summary: BootstrapSummary }
  | { ok: false; error: BootstrapError };

const PROBE_TIMEOUT_MS = 30_000;
const FINALIZE_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const TREE_TIMEOUT_MS = 10 * 60_000;
// The ensure step's own run is bounded at 90 s (ensure-server.ts); this bounds the ssh side.
const ENSURE_TIMEOUT_MS = 2 * 60_000;

// ── pins ─────────────────────────────────────────────────────────────────────

const DEFAULT_PINS: PinSet = pinsJson;

function archiveOf(name: string | undefined): PinFile['archive'] {
  if (name === undefined) return undefined;
  if (name === 'tar.gz' || name === 'zip') return name;
  throw new Error(`build/runtime-pins.json names an unknown archive: ${name}`);
}

/**
 * A pin in the form the remote scripts take. The dest is the file the install makes: for an
 * archive, the file the archive yields after its renames (remote-scripts.test.ts), which is the
 * layout's name for the binary (runtimeBinaryName).
 */
function pinOf(entry: PinEntry, dest: string): PinFile {
  const archive = archiveOf(entry.archive);
  return {
    url: entry.url,
    sha256: entry.sha256,
    dest,
    ...(archive ? { archive } : {}),
    ...(entry.stripComponents !== undefined ? { stripComponents: entry.stripComponents } : {}),
    ...(entry.rename ? { rename: entry.rename } : {}),
  };
}

/**
 * The sha256 a push must find, or null when the pin gives none. A file pin's sha256 is the file's
 * own. An archive pin's sha256 hashes the archive, so only its binSha256 names the binary, and a pin
 * without one is never pushed (fail closed, spec 5.5).
 */
function pushShaOf(entry: PinEntry): string | null {
  if (entry.archive === undefined) return entry.sha256;
  return entry.binSha256 ?? null;
}

// ── local files ──────────────────────────────────────────────────────────────

/** Every regular file under dir, `/`-separated and relative, with its permission bits. */
async function treeOf(dir: string, rel = ''): Promise<TreeFile[]> {
  const out: TreeFile[] = [];
  for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
    const full = path.join(dir, relPath);
    if (entry.isDirectory()) {
      out.push(...(await treeOf(dir, relPath)));
    } else if (entry.isFile()) {
      const st = await stat(full);
      out.push({ path: relPath, data: await readFile(full), mode: st.mode & 0o777 });
    } else {
      throw new Error(`not a regular file, so it is not pushed: ${full}`);
    }
  }
  return out;
}

// ── one run ──────────────────────────────────────────────────────────────────

interface Ctx {
  family: ShellFamily;
  rp: typeof path.posix;
  runtimeRoot: string;
  hcRoot: string;
  pins: PinSet;
  noDownload: boolean;
  runtime: LocalRuntime;
  /** True when B is this build's own OS and arch, so A's binaries run there. */
  sameOs: boolean;
  platform: MachinePlatform;
  /** One remote script; its stdin is the value a push sends. */
  run(command: RemoteCommand, timeoutMs: number, stdin?: Buffer): Promise<SshExecResult>;
}

const fail = (error: BootstrapError): BootstrapOutcome => ({ ok: false, error });

/** A script's own failure is the step's; without a result line, the ssh failure is. */
function scriptError(
  r: SshExecResult,
  step: 'download' | 'unpack' | 'disk' | 'start',
): BootstrapError | null {
  const line = parseResultLine(r.stdout);
  if (line?.ok === true) return null;
  if (line?.ok === false) return { code: 'install_failed', step: line.step, detail: line.detail };
  if (r.failure !== null) return r.failure;
  return { code: 'install_failed', step, detail: 'the remote script printed no result' };
}

/**
 * Puts one binary at `placed`. The pinned download comes first. A failed download is pushed from A
 * only when A runs on B's own platform and the pin names the binary's sha256, which the push is
 * checked against on A and on B. Without that sha, the push is refused (fail closed).
 */
async function stageBinary(
  c: Ctx,
  o: { stagingDir: string; entry: PinEntry; dest: string; localExe: string | null; placed: string },
): Promise<BootstrapError | null> {
  const expected = pushShaOf(o.entry);
  const canPush = c.sameOs && o.localExe !== null && expected !== null;
  if (!c.noDownload) {
    const r = await c.run(
      downloadCommand(c.family, { stagingDir: o.stagingDir, pins: [pinOf(o.entry, o.dest)] }),
      DOWNLOAD_TIMEOUT_MS,
    );
    const line = parseResultLine(r.stdout);
    if (line?.ok === true) return null;
    if (line === null && r.failure !== null) return r.failure;
    // A checksum or unpack failure is not a download failure: the bytes arrived and were wrong.
    if (line?.ok === false && line.step !== 'download') {
      return { code: 'install_failed', step: line.step, detail: line.detail };
    }
    if (!canPush) {
      const detail = line?.ok === false ? line.detail : 'the download printed no result';
      return {
        code: 'install_failed',
        step: 'download',
        detail: `${detail}; ${pushRefusal(c, o, expected)}`,
      };
    }
  } else if (!canPush) {
    return { code: 'install_failed', step: 'download', detail: pushRefusal(c, o, expected) };
  }
  if (o.localExe === null || expected === null) {
    return { code: 'install_failed', step: 'download', detail: pushRefusal(c, o, expected) };
  }
  const data = await readFile(o.localExe);
  if (sha256Of(data) !== expected) {
    return {
      code: 'install_failed',
      step: 'checksum',
      detail: `this controller's ${o.dest} is not the pinned binary`,
    };
  }
  const r = await c.run(
    receiveFileCommand(c.family, { path: o.placed, sha256: expected, size: data.length }),
    DOWNLOAD_TIMEOUT_MS,
    data,
  );
  return scriptError(r, 'download');
}

function pushRefusal(c: Ctx, o: { localExe: string | null }, expected: string | null): string {
  if (expected === null) {
    return 'the pin has no binSha256, so this controller will not push the binary (fail closed)';
  }
  if (!c.sameOs) return 'B needs internet, or a controller on the same OS';
  if (o.localExe === null) {
    return 'this controller has no copy to push (a dev build needs CONDUIT_NODE_BINARY)';
  }
  return 'B needs internet, or a controller on the same OS';
}

/** The server tree: A's bundle packed as ustar, each file checked by the remote (plan decision 6). */
async function pushTree(c: Ctx, dir: string, files: TreeFile[]): Promise<BootstrapError | null> {
  const r = await c.run(
    receiveTreeCommand(c.family, { dir, manifest: manifestOf(files) }),
    TREE_TIMEOUT_MS,
    packTree(files),
  );
  return scriptError(r, 'unpack');
}

async function finalize(c: Ctx, root: string, version: string): Promise<BootstrapError | null> {
  const r = await c.run(
    finalizeCommand(c.family, { runtimeRoot: root, version }),
    FINALIZE_TIMEOUT_MS,
  );
  return scriptError(r, 'unpack');
}

/**
 * Lays out one version, as prepareRuntime does (plan decision 3, RS-D11). Every piece is staged
 * under a .tmp name and finalized in an order where the version dir comes last: the probe counts a
 * version dir as installed, so a run that fails earlier must leave none, and the next run restages.
 */
async function install(
  c: Ctx,
  version: string,
  nodeName: string,
  hcName: string,
  shimName: string,
): Promise<BootstrapError | null> {
  const { rp } = c;
  const appTmp = rp.join(c.runtimeRoot, `${version}.tmp`);
  const hcTmp = rp.join(c.hcRoot, `${HC_PINNED_VERSION}.tmp`);
  const shimTmp = rp.join(c.runtimeRoot, `${shimName}.tmp`);
  const remotePins = c.pins[c.platform.pin];

  // 1. hc, into conduit-hc/<hcVersion>, finalized on its own.
  const hc = await stageBinary(c, {
    stagingDir: hcTmp,
    entry: remotePins.hc,
    dest: hcName,
    localExe: c.runtime.hcExe,
    placed: rp.join(hcTmp, hcName),
  });
  if (hc) return hc;
  const hcFinal = await finalize(c, c.hcRoot, HC_PINNED_VERSION);
  if (hcFinal) return hcFinal;

  // 2. Node and the server tree, into <ver>.tmp. Not finalized yet.
  const node = await stageBinary(c, {
    stagingDir: appTmp,
    entry: remotePins.node,
    dest: nodeName,
    localExe: c.runtime.nodeExe,
    placed: rp.join(appTmp, nodeName),
  });
  if (node) return node;
  const tree = await pushTree(c, rp.join(appTmp, 'server'), await treeOf(c.runtime.serverDir));
  if (tree) return tree;

  // 3. The shim dir: its one pushed file, and a node copied on B from <ver>.tmp (the copy's
  // version argument takes the tmp name, which the script's checks allow).
  const shim = await pushTree(c, shimTmp, [
    { path: SHIM_LEAF, data: await readFile(c.runtime.shimFile), mode: 0o644 },
  ]);
  if (shim) return shim;
  const copy = await c.run(
    copyNodeIntoShimCommand(c.family, {
      runtimeRoot: c.runtimeRoot,
      version: `${version}.tmp`,
      shimDir: rp.join(c.runtimeRoot, shimName),
    }),
    FINALIZE_TIMEOUT_MS,
  );
  const copied = scriptError(copy, 'unpack');
  if (copied) return copied;
  const shimFinal = await finalize(c, c.runtimeRoot, shimName);
  if (shimFinal) return shimFinal;

  // 4. The version dir last: once it exists, every piece it needs is in place.
  return finalize(c, c.runtimeRoot, version);
}

/** One remote script over the batch ssh path; its stdin is the value a push sends. */
type RemoteRun = (
  command: RemoteCommand,
  timeoutMs: number,
  stdin?: Buffer,
) => Promise<SshExecResult>;

function runOn(o: Pick<BootstrapperOptions, 'ssh' | 'exec'>, target: string): RemoteRun {
  return (command, timeoutMs, stdin) =>
    o.exec({
      ...o.ssh,
      target,
      command,
      timeoutMs,
      ...(stdin ? { stdin } : {}),
    });
}

type ProbeOutcome =
  | { ok: true; family: ShellFamily; probed: ProbeResult }
  | { ok: false; error: BootstrapError };

/**
 * The family, then the probe of one target. An install starts with it, and so does the agent
 * re-probe, so both read the machine the same way.
 */
async function probeRemote(run: RemoteRun): Promise<ProbeOutcome> {
  // 1. The family: which shell the probe must be written for (decision 1).
  const fam = await run(familyProbeCommand(), PROBE_TIMEOUT_MS);
  const family = parseFamily(fam.stdout);
  if (family === null) {
    return {
      ok: false,
      error: fam.failure ?? {
        code: 'ssh_failed',
        detail: 'the remote shell is not sh, PowerShell or cmd.exe',
      },
    };
  }
  // 2. The probe.
  const pr = await run(probeCommand(family), PROBE_TIMEOUT_MS);
  const probed = parseProbe(pr.stdout);
  if ('error' in probed) {
    return { ok: false, error: pr.failure ?? { code: 'ssh_failed', detail: probed.detail } };
  }
  return { ok: true, family, probed };
}

/** What an agent re-probe found: the CLIs on the machine's PATH, or why the probe failed. */
export type AgentProbe = { ok: true; agents: string[] } | { ok: false; detail: string };

/**
 * The owner's agent re-probe (plan decision 4): the bootstrap's own probe over the batch ssh path,
 * kept to the CLIs it lists. It writes nothing; the caller stores what it reads.
 */
export function createAgentProbe(
  o: Pick<BootstrapperOptions, 'ssh' | 'exec'>,
): (target: string) => Promise<AgentProbe> {
  return async (target) => {
    const probing = await probeRemote(runOn(o, target));
    if (!probing.ok) {
      const { error } = probing;
      return {
        ok: false,
        detail: 'detail' in error && typeof error.detail === 'string' ? error.detail : error.code,
      };
    }
    return { ok: true, agents: probing.probed.agents };
  };
}

function runtimeEndpoint(
  target: string,
  userData: string,
  platform: MachinePlatform,
  version: string,
): SshEndpoint {
  const rp = platform.os === 'windows' ? path.win32 : path.posix;
  const appDir = rp.join(userData, 'runtime', version);
  return {
    target,
    userData,
    node: rp.join(appDir, runtimeBinaryName('node', platform.node)),
    mainJs: rp.join(appDir, 'server', 'main.js'),
  };
}

export function createRuntimeEndpointProbe(
  o: Pick<BootstrapperOptions, 'ssh' | 'exec'>,
): (stale: SshEndpoint) => Promise<SshEndpoint | null> {
  return async (stale) => {
    const probing = await probeRemote(runOn(o, stale.target));
    if (!probing.ok) return null;
    const { os, arch, userData, installed, recorded } = probing.probed;
    const platform = machinePlatformOf(os, arch);
    if (
      platform === null ||
      userData !== stale.userData ||
      recorded === null ||
      recorded.linkMajor !== LINK_PROTOCOL.major ||
      !/^[0-9][0-9A-Za-z.+-]*$/.test(recorded.version) ||
      !installed.includes(recorded.version)
    )
      return null;

    const rp = platform.os === 'windows' ? path.win32 : path.posix;
    const oldVersion = rp.basename(rp.dirname(rp.dirname(stale.mainJs)));
    const old = runtimeEndpoint(stale.target, userData, platform, oldVersion);
    // Only a collected version directory justifies replacing a saved entry point.
    if (
      !/^[0-9][0-9A-Za-z.+-]*$/.test(oldVersion) ||
      stale.node !== old.node ||
      stale.mainJs !== old.mainJs ||
      installed.includes(oldVersion)
    )
      return null;
    return runtimeEndpoint(stale.target, userData, platform, recorded.version);
  };
}

async function bootstrapOnce(o: BootstrapperOptions, target: string): Promise<BootstrapOutcome> {
  const run = runOn(o, target);

  // 1 and 2. The family and the probe, then the plan. Unsupported and incompatible stop before
  // anything is copied.
  const probing = await probeRemote(run);
  if (!probing.ok) return fail(probing.error);
  const { family, probed } = probing;
  const plan = planInstall({ version: o.local.version, linkMajor: o.local.linkMajor }, probed);
  const platform = machinePlatformOf(probed.os, probed.arch);
  if (plan.kind === 'unsupported' || platform === null) {
    return fail({ code: 'remote_unsupported', os: probed.os, arch: probed.arch });
  }
  if (plan.kind === 'incompatible') return fail({ code: 'peer_incompatible', remote: plan.remote });

  if (plan.kind === 'desktop-closed') return fail({ code: 'remote_app_closed' });

  const rp = platform.os === 'windows' ? path.win32 : path.posix;
  const runtimeRoot = rp.join(probed.userData, 'runtime');
  const hcRoot = rp.join(runtimeRoot, 'conduit-hc');
  const shimName = shimDirName(CURRENT_SHIM_GENERATION);
  const nodeName = runtimeBinaryName('node', platform.node);
  const hcName = runtimeBinaryName('hc', platform.node);

  // 3. Which version to run, and whether to copy. An attach runs the recorded version when its dir
  // is there. Otherwise the local build is installed, so ensure has a node and main.js to run; the
  // running newer server then answers and is never downgraded (ensure-server.ts).
  const localPresent = probed.installed.includes(o.local.version);
  const recordedPresent = plan.kind === 'attach' && probed.installed.includes(plan.version);
  const version = recordedPresent && plan.kind === 'attach' ? plan.version : o.local.version;
  const needsCopy = plan.kind === 'attach' ? !recordedPresent : !localPresent;
  const copied = needsCopy && !localPresent;

  const ctx: Ctx = {
    family,
    rp,
    platform,
    runtimeRoot,
    hcRoot,
    pins: o.pins ?? DEFAULT_PINS,
    noDownload: o.noDownload,
    runtime: o.runtime,
    // The app's ad hoc signatures change the Mac binaries' hashes (macOS linked-machine plan).
    sameOs: o.local.platform === platform.node && o.local.arch === platform.arch,
    run,
  };
  if (copied) {
    const failure = await install(ctx, o.local.version, nodeName, hcName, shimName);
    if (failure) return fail(failure);
  }

  // 4. Ensure: the installed node starts the server under the probe's start method.
  const start = startMethodOf(probed);
  const ssh = runtimeEndpoint(target, probed.userData, platform, version);
  const ensure = await run(
    ensureCommand(family, {
      node: ssh.node,
      mainJs: ssh.mainJs,
      userData: probed.userData,
      method: start.method,
      survivesLogout: start.survivesLogout,
      shimDir: rp.join(runtimeRoot, shimName),
      hcExe: rp.join(hcRoot, HC_PINNED_VERSION, hcName),
    }),
    ENSURE_TIMEOUT_MS,
  );
  const line = parseResultLine(ensure.stdout);
  if (line === null) {
    return fail(
      ensure.failure ?? {
        code: 'install_failed',
        step: 'start',
        detail: 'the ensure step printed no result',
      },
    );
  }
  if (!line.ok) return fail({ code: 'install_failed', step: line.step, detail: line.detail });

  return {
    ok: true,
    ssh,
    summary: {
      os: platform.os,
      arch: platform.arch,
      installed: copied && plan.kind !== 'upgrade',
      // An upgrade restarts the older server even when its version dir was already there.
      upgraded: plan.kind === 'upgrade',
      reused: !copied,
      survivesLogout: line.survivesLogout === true,
      version: typeof line.version === 'string' ? line.version : version,
      agents: probed.agents,
    },
  };
}

/**
 * The machine block a pinned ssh record carries (plan decision 1). Written by the composer once the
 * peer is pinned: the pin is the record this block belongs to, and the bootstrap has no store.
 */
export function machineMetaOf(summary: BootstrapSummary): MachineMeta {
  return {
    os: summary.os,
    arch: summary.arch,
    version: summary.version,
    mode: 'full',
    agents: [...summary.agents],
    enabled: true,
    survivesLogout: summary.survivesLogout,
  };
}

/**
 * The bootstrap for one target. Concurrent calls for a target share one run (plan T4.2), so two
 * clicks cannot race two installs into the same tmp folders.
 */
export function createBootstrapper(
  o: BootstrapperOptions,
): (target: string) => Promise<BootstrapOutcome> {
  const inflight = new Map<string, Promise<BootstrapOutcome>>();
  return (target) => {
    const existing = inflight.get(target);
    if (existing) return existing;
    const started = bootstrapOnce(o, target).catch(
      (error: unknown): BootstrapOutcome =>
        fail({
          code: 'install_failed',
          step: 'disk',
          detail: error instanceof Error ? error.message : String(error),
        }),
    );
    const settled = started.finally(() => inflight.delete(target));
    inflight.set(target, settled);
    return settled;
  };
}
