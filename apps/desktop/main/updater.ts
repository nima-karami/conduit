import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { app, autoUpdater as electronAutoUpdater, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import { debInstallFailure } from './deb-install-failure';
import { relaunchApp } from './relaunch';

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours
// A release's Mac files are uploaded last (mac-app spec §1), so the feed is often only minutes away.
const MISSING_FEED_RETRY_MS = 20 * 60 * 1000;
export const UPDATES_UNAVAILABLE_MSG = "Updates aren't available in this build.";
const MAC_TRANSLOCATED_MSG =
  "macOS is running Conduit from a temporary copy, so it can't update itself. Quit Conduit, move it to the Applications folder in Finder, then open it from there.";
const MAC_DISK_IMAGE_MSG =
  "Conduit is running from its disk image, so it can't update itself. Quit Conduit, drag it to the Applications folder, then open it from there.";
const MAC_REFUSED_MSG =
  "macOS refused the update because its signature doesn't match this copy of Conduit. The installed version still works.";

let intervalId: ReturnType<typeof setInterval> | null = null;
// The version offered by the most recent `update-available`. electron-updater's
// `download-progress` event carries only byte/percent info — no version — so we stash
// it here and echo it on every `downloading` message; otherwise the renderer card would
// read an undefined version mid-download and render "Updating to v?…".
let pendingVersion: string | undefined;
// The downloaded update file of the most recent `update-downloaded`. An install failure
// arrives as a bare `error` with no file, so the .deb path has to be remembered here.
let pendingDownloadedFile: string | null = null;
let explicitInstallInProgress = false;
let downloadedAt: number | null = null;
let downloadedVersion: string | undefined;
type UpdateStatus = Extract<HostToWebview, { type: 'updateStatus' }>;
let lastStatus: UpdateStatus | null = null;
// An install failure no window has shown yet. Apart from lastStatus, which a new download replaces.
let untoldFailure: UpdateStatus | null = null;
// macOS only: the downloaded update, and whether Squirrel has accepted it. electron-updater's own
// `update-downloaded` comes before Squirrel checks the signature (mac-app spec §1).
let macDownload: UpdateStatus | null = null;
let macAccepted = false;
// The failure arrives as a later event there; elsewhere it comes inside the quitAndInstall call.
let macInstallRequested = false;
let missingFeedTimer: ReturnType<typeof setTimeout> | null = null;

// An unpacked build (electron-builder --dir) is isPackaged but ships no
// resources/app-update.yml; electron-updater then ENOENTs on every check.
export function updatesSupported(resourcesPath: string, exists: (p: string) => boolean): boolean {
  return exists(path.join(resourcesPath, 'app-update.yml'));
}

function isSupported(): boolean {
  return updatesSupported(process.resourcesPath, fs.existsSync);
}

/** Why this copy can never replace itself, or null. Measured: a translocated copy stays as it is. */
export function macUpdateBlock(
  execPath: string,
  isWritable: (dir: string) => boolean,
): string | null {
  if (execPath.includes('/AppTranslocation/')) return MAC_TRANSLOCATED_MSG;
  const folder = /^(\/Volumes\/.*)\/[^/]+\.app\/Contents\/MacOS\//.exec(execPath)?.[1];
  // An external disk is also under /Volumes, but it can be written to.
  return folder !== undefined && !isWritable(folder) ? MAC_DISK_IMAGE_MSG : null;
}

function isWritableDir(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** The status to show when this copy can't update, or null when it can. */
function unsupportedStatus(): UpdateStatus | null {
  const blocked =
    process.platform === 'darwin' ? macUpdateBlock(process.execPath, isWritableDir) : null;
  const message = blocked ?? (isSupported() ? null : UPDATES_UNAVAILABLE_MSG);
  return message === null ? null : { type: 'updateStatus', status: 'unsupported', message };
}

function macErrorKind(err: unknown): 'missing-feed' | 'refused' | 'other' {
  if (!(err instanceof Error)) return 'other';
  if ('code' in err && err.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return 'missing-feed';
  if ('domain' in err && err.domain === 'SQRLCodeSignatureErrorDomain') return 'refused';
  return /did not pass validation|failed to satisfy specified code requirement/.test(err.message)
    ? 'refused'
    : 'other';
}

/** Its card is about one attempt, so one window hears of it once. */
const isInstallFailure = (m: UpdateStatus) => m.status === 'error' && m.installing === true;

let lastSend: ((msg: HostToWebview) => void) | null = null;

export function cgroupScopeKind(cgroup: string): string {
  const lines = cgroup.trim().split('\n');
  const line =
    lines.find((entry) => entry.startsWith('0::')) ??
    lines.find((entry) => /^\d+:name=systemd:/.test(entry)) ??
    lines[0];
  const leaf =
    line
      ?.replace(/^\d+:[^:]*:/, '')
      .split('/')
      .at(-1) ?? '';
  if (/^session-[^/]+\.scope$/.test(leaf)) return 'session.scope';
  if (/^app-[^/]+\.scope$/.test(leaf)) return 'app.scope';
  if (leaf.endsWith('.scope')) return 'terminal-or-other.scope';
  if (leaf.endsWith('.service')) return 'service';
  return 'other';
}

function linuxSessionState() {
  let scopeKind = 'unavailable';
  try {
    scopeKind = cgroupScopeKind(fs.readFileSync('/proc/self/cgroup', 'utf8'));
  } catch {
    // /proc can be unavailable in a sandbox.
  }
  const result = spawnSync(
    '/usr/bin/loginctl',
    ['show-session', 'self', '--property=Id', '--value'],
    {
      encoding: 'utf8',
      timeout: 1000,
      env: { ...process.env, LC_ALL: 'C' },
    },
  );
  const id = result.stdout?.trim();
  const sessionId = result.status === 0 && id && /^[a-z0-9]+$/i.test(id) ? id : null;
  const sessionLookup = sessionId
    ? 'found'
    : !result.error && result.stderr?.includes('Caller does not belong to any known session')
      ? 'none'
      : 'unavailable';
  return { scopeKind, sessionId, sessionLookup };
}

/** The `NoNewPrivs` field of /proc/<pid>/status: when set, setuid pkexec can't work. */
export function noNewPrivsFromStatus(status: string): boolean | null {
  const match = /^NoNewPrivs:\s*(\d)/m.exec(status);
  return match ? match[1] === '1' : null;
}

function readNoNewPrivs(): boolean | null {
  try {
    return noNewPrivsFromStatus(fs.readFileSync('/proc/self/status', 'utf8'));
  } catch {
    // /proc can be unavailable in a sandbox.
    return null;
  }
}

const debInstallers = new Map([
  ['snap-store_snap-store.desktop', 'App Center'],
  ['org.gnome.Software.desktop', 'GNOME Software'],
  ['org.kde.discover.desktop', 'Discover'],
  ['gdebi.desktop', 'GDebi'],
]);

function redactDiagnostic(message: unknown): string {
  return (
    String(message)
      .split(os.homedir())
      .join('~')
      // A release download redirects to a signed URL, and electron-updater quotes it and the headers.
      .replace(/(https?:\/\/[^\s"'?]+)\?[^\s"')]*/g, '$1?<redacted>')
      .replace(
        /"([\w-]*(?:cookie|authorization|token)[\w-]*)":\s*(?:\[[^\]]*\]|"(?:[^"\\]|\\.)*")/gi,
        '"$1": "<redacted>"',
      )
      .slice(0, 4000)
  );
}

function httpStatus(err: unknown): number {
  if (!(err instanceof Error)) return Number.NaN;
  return 'statusCode' in err
    ? Number(err.statusCode)
    : Number(/HttpError: (\d{3})\b/.exec(err.message)?.[1]);
}

/** What of a failed update is logged: the text quotes URLs and response headers. */
function failureFacts(err: unknown) {
  const net = err instanceof Error ? /net::ERR_[A-Z_]+/.exec(err.message)?.[0] : undefined;
  return { error: err, status: httpStatus(err) || undefined, net };
}

/** electron-updater puts stacks, URLs and response headers in its messages. */
function updateErrorMessage(err: unknown, installing: boolean): string {
  const message = err instanceof Error ? err.message : String(err);
  if (
    /net::ERR_(?!CERT|HTTP)|\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT)\b/.test(
      message,
    )
  )
    return "Conduit couldn't reach the update server. Check your connection and try again.";
  const code = err instanceof Error && 'code' in err ? String(err.code) : '';
  const status = httpStatus(err);
  if (status === 404 || /^ERR_UPDATER_(?:CHANNEL_FILE|ZIP_FILE|ASSET)_NOT_FOUND$/.test(code))
    return "The update files aren't available yet. Try again later.";
  if (status >= 400) return 'The update server returned an error. Try again later.';
  return `Conduit couldn't ${installing ? 'install the update' : 'update'}. The details are in the log.`;
}

async function openSystemInstaller(
  file: string,
  onEvent: UpdaterErrorContext['onEvent'],
): Promise<string | null> {
  const handler = spawnSync(
    '/usr/bin/xdg-mime',
    ['query', 'default', 'application/vnd.debian.binary-package'],
    { encoding: 'utf8', timeout: 1000 },
  );
  if (handler.error) throw handler.error;
  if (handler.status !== 0) {
    onEvent('deb-installer-open-failed', {
      reason: 'handler-query-failed',
      stderr: redactDiagnostic(handler.stderr),
    });
    return null;
  }
  const desktopId = handler.stdout.trim();
  const name = debInstallers.get(desktopId);
  if (!name) {
    onEvent('deb-installer-open-failed', {
      reason: 'unrecognized-handler',
      desktopId: redactDiagnostic(desktopId),
    });
    return null;
  }
  const error = await shell.openPath(file);
  if (error) {
    onEvent('deb-installer-open-failed', { reason: 'open-failed' });
    return null;
  }
  return name;
}

export function initUpdater(
  /** False when no window was there to show the message. */
  deliver: (msg: HostToWebview) => boolean,
  onEvent: (event: string, data?: Record<string, unknown>) => void = () => {},
  windowState: () => { focused: boolean; visible: boolean } = () => ({
    focused: false,
    visible: false,
  }),
): () => void {
  // Only the mac-update scenario sets this, with macOS's own updater replaced
  // (test/e2e/helpers/mac-preload-helpers.mjs). A packaged app ignores it.
  const e2e =
    !app.isPackaged && process.env.CONDUIT_E2E === '1' && process.env.CONDUIT_E2E_UPDATER === '1';
  if (!app.isPackaged && !e2e) return () => {};

  const send = (msg: HostToWebview) => {
    const shown = deliver(msg);
    if (msg.type !== 'updateStatus') return;
    if (isInstallFailure(msg)) {
      untoldFailure = shown ? null : msg;
      lastStatus = null;
    } else lastStatus = msg;
  };
  lastSend = send;

  const unsupported = e2e ? null : unsupportedStatus();
  if (e2e) (globalThis as { __conduitUpdater?: typeof autoUpdater }).__conduitUpdater = autoUpdater;
  if (unsupported) {
    onEvent('unsupported', { message: unsupported.message });
    send(unsupported);
    return () => {
      lastSend = null;
      lastStatus = null;
    };
  }
  const isMac = process.platform === 'darwin';

  const originalLogger = autoUpdater.logger;
  let pkexecCommand: string | undefined;
  const pkexecAttempts: { command: string; stderr: string }[] = [];
  autoUpdater.logger = {
    debug(message) {
      originalLogger?.debug?.(message);
    },
    info(message) {
      const line = typeof message === 'string' ? message : '';
      if (line.startsWith('Install: isSilent:')) pkexecAttempts.length = 0;
      const args = /^Executing: pkexec with args:(.*)$/.exec(line)?.[1];
      pkexecCommand =
        args === undefined ? undefined : (/,-c,'([a-z-]+)/.exec(args)?.[1] ?? 'unknown');
      originalLogger?.info(message);
    },
    warn(message) {
      originalLogger?.warn(message);
    },
    error(message) {
      if (pkexecCommand !== undefined) {
        pkexecAttempts.push({
          command: pkexecCommand,
          stderr: redactDiagnostic(message),
        });
        pkexecCommand = undefined;
      }
      originalLogger?.error(message);
    },
  };

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  const listening: Array<() => void> = [];
  const listen: typeof autoUpdater.on = (event, listener) => {
    listening.push(() => autoUpdater.removeListener(event, listener));
    return autoUpdater.on(event, listener);
  };

  listen('checking-for-update', () => {
    onEvent('checking');
    send({ type: 'updateStatus', status: 'checking' });
  });

  listen('update-available', (info) => {
    pendingVersion = info.version;
    macAccepted = false;
    onEvent('available', { version: info.version });
    send({
      type: 'updateStatus',
      status: 'available',
      version: info.version,
      releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : undefined,
    });
  });

  listen('download-progress', (progress) => {
    send({
      type: 'updateStatus',
      status: 'downloading',
      version: pendingVersion,
      percent: Math.round(progress.percent),
    });
  });

  listen('update-downloaded', (info) => {
    if (info.downloadedFile !== pendingDownloadedFile) autoUpdater.autoInstallOnAppQuit = true;
    pendingDownloadedFile = info.downloadedFile;
    downloadedAt = Date.now();
    downloadedVersion = info.version;
    onEvent('downloaded', { version: info.version });
    const ready: UpdateStatus = {
      type: 'updateStatus',
      status: 'ready',
      version: info.version,
      releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : undefined,
    };
    if (isMac) macDownload = ready;
    else send(ready);
  });

  const onMacAccepted = () => {
    macAccepted = true;
    onEvent('accepted', { version: macDownload?.version });
    if (macDownload) send(macDownload);
  };
  if (isMac) electronAutoUpdater.on('update-downloaded', onMacAccepted);

  const onMissingFeed = () => {
    onEvent('no-mac-feed');
    send(macAccepted && macDownload ? macDownload : { type: 'updateStatus', status: 'up-to-date' });
    missingFeedTimer ??= setTimeout(() => {
      missingFeedTimer = null;
      // The updater's `error` event reports it.
      void autoUpdater.checkForUpdates().catch(() => {});
    }, MISSING_FEED_RETRY_MS);
  };

  listen('update-not-available', () => {
    onEvent('up-to-date');
    send({ type: 'updateStatus', status: 'up-to-date' });
  });

  listen('error', (err) => {
    const kind = isMac ? macErrorKind(err) : 'other';
    if (kind === 'missing-feed') {
      onMissingFeed();
      return;
    }
    if (kind === 'refused') {
      macInstallRequested = false;
      onEvent('refused', { version: pendingVersion, error: err });
      send({
        type: 'updateStatus',
        status: 'refused',
        version: pendingVersion,
        message: MAC_REFUSED_MSG,
      });
      return;
    }
    const match =
      err instanceof Error ? /^Command pkexec exited with code (\d+)$/.exec(err.message) : null;
    if (
      process.platform === 'linux' &&
      pendingDownloadedFile?.toLowerCase().endsWith('.deb') &&
      match
    ) {
      const environment = Object.fromEntries(
        [
          'DISPLAY',
          'WAYLAND_DISPLAY',
          'XDG_SESSION_ID',
          'XDG_SESSION_TYPE',
          'DBUS_SESSION_BUS_ADDRESS',
        ].map((key) => [key, Boolean(process.env[key])]),
      );
      onEvent('deb-install-diagnostic', {
        exitCode: Number(match[1]),
        pkexecAttempts: [...pkexecAttempts],
        ...linuxSessionState(),
        environment,
        ...windowState(),
        version: downloadedVersion,
        noNewPrivs: readNoNewPrivs(),
        fileExists: fs.existsSync(pendingDownloadedFile),
        ageSeconds: downloadedAt === null ? null : Math.floor((Date.now() - downloadedAt) / 1000),
      });
    }
    if (
      explicitInstallInProgress &&
      process.platform === 'linux' &&
      pendingDownloadedFile?.toLowerCase().endsWith('.deb')
    ) {
      autoUpdater.autoInstallOnAppQuit = false;
    }
    void handleUpdaterError(err, {
      platform: process.platform,
      downloadedFile: pendingDownloadedFile,
      openInstaller: explicitInstallInProgress
        ? (file) => openSystemInstaller(file, onEvent)
        : undefined,
      installing: explicitInstallInProgress || macInstallRequested,
      send,
      onEvent,
    });
    macInstallRequested = false;
  });

  // The updater's `error` event reports it.
  void autoUpdater.checkForUpdates().catch(() => {});

  intervalId = setInterval(() => {
    // The updater's `error` event reports it.
    void autoUpdater.checkForUpdates().catch(() => {});
  }, CHECK_INTERVAL_MS);

  return () => {
    if (intervalId) {
      clearInterval(intervalId);
      intervalId = null;
    }
    if (missingFeedTimer) {
      clearTimeout(missingFeedTimer);
      missingFeedTimer = null;
    }
    if (isMac) {
      electronAutoUpdater.removeListener('update-downloaded', onMacAccepted);
      // Elsewhere the update can install on quit, after this, and a failure there is still logged.
      for (const remove of listening) remove();
    }
    macDownload = null;
    macAccepted = false;
    macInstallRequested = false;
    lastStatus = null;
    untoldFailure = null;
    lastSend = null;
    autoUpdater.logger = originalLogger;
  };
}

interface UpdaterErrorContext {
  platform: string;
  downloadedFile: string | null;
  /** The user asked to install, so the renderer shows the failure instead of leaving it in About. */
  installing?: boolean;
  openInstaller?: (file: string) => Promise<string | null>;
  send: (msg: HostToWebview) => void;
  onEvent: (event: string, data?: Record<string, unknown>) => void;
}

// electron-updater emits `error` for install failures too (DebUpdater catches them and
// dispatches), so an unrecognised failure must keep its plain message.
export async function handleUpdaterError(err: unknown, ctx: UpdaterErrorContext): Promise<void> {
  const installing = ctx.installing ? { installing: true } : {};
  const failure = debInstallFailure({
    platform: ctx.platform,
    downloadedFile: ctx.downloadedFile,
    error: err,
  });
  if (failure) {
    ctx.onEvent('deb-install-failed', { command: failure.command });
    let message = failure.message;
    if (ctx.openInstaller && ctx.downloadedFile) {
      try {
        const installer = await ctx.openInstaller(ctx.downloadedFile);
        if (installer) {
          message = `The update opened in ${installer}. Click Install there, then restart Conduit. You can also install it from a terminal:`;
          ctx.onEvent('deb-installer-opened');
        }
      } catch (error) {
        ctx.onEvent('deb-installer-open-failed', {
          reason: 'exception',
          error,
        });
      }
    }
    ctx.send({
      type: 'updateStatus',
      status: 'error',
      message,
      command: failure.command,
      ...installing,
    });
    return;
  }
  ctx.onEvent('error', failureFacts(err));
  ctx.send({
    type: 'updateStatus',
    status: 'error',
    message: updateErrorMessage(err, ctx.installing === true),
    ...installing,
  });
}

export function checkForUpdate(): void {
  if (!app.isPackaged) return;
  const unsupported = unsupportedStatus();
  if (unsupported) {
    lastSend?.(unsupported);
    return;
  }
  // The updater's `error` event reports it.
  void autoUpdater.checkForUpdates().catch(() => {});
}

/**
 * How to call `quitAndInstall`: a .deb install must not let electron-updater relaunch, since its
 * `app.relaunch()` child can never use pkexec (CON-74). AppImageUpdater already relaunches with
 * a Node spawn, and needs isForceRunAfter, or it runs the new AppImage to exit after install.
 */
export function installPlan(
  platform: string,
  env: NodeJS.ProcessEnv,
): { forceRunAfter: boolean; relaunchOurselves: boolean } {
  const ownRelaunch = platform === 'linux' && !env.APPIMAGE;
  return { forceRunAfter: !ownRelaunch, relaunchOurselves: ownRelaunch };
}

/** On a Mac an earlier request would quit later, whenever Squirrel finished (MacUpdater.js). */
export function canInstallUpdate(): boolean {
  return process.platform !== 'darwin' || macAccepted;
}

/** The status a window opened on a Mac missed; elsewhere a new window starts with none. */
export function updateStatusForNewWindow(): HostToWebview | null {
  if (process.platform !== 'darwin') return null;
  const status = untoldFailure ?? lastStatus;
  untoldFailure = null;
  return status;
}

/** False when there was nothing to install; the app then stays open. */
export function quitAndInstall(): boolean {
  if (!canInstallUpdate()) {
    // Callers check first, so the accepted update was replaced while the windows were closing.
    macInstallRequested = true;
    autoUpdater.emit(
      'error',
      new Error('The accepted update was replaced before it could install'),
    );
    return false;
  }
  // isSilent=true: with the one-click installer the update applies with no installer UI.
  // (The old `false` showed the full wizard.)
  const plan = installPlan(process.platform, process.env);
  // BaseUpdater emits this (in a setImmediate, before quitting) only when the install went
  // through; a failed or ignored install ("quitAndInstallCalled is set") emits nothing.
  const relaunchAfterInstall = () => relaunchApp();
  if (plan.relaunchOurselves) {
    electronAutoUpdater.once('before-quit-for-update', relaunchAfterInstall);
  }
  explicitInstallInProgress = true;
  macInstallRequested = process.platform === 'darwin';
  try {
    autoUpdater.quitAndInstall(true, plan.forceRunAfter);
  } finally {
    explicitInstallInProgress = false;
    // Queued after BaseUpdater's setImmediate, so it runs once that emit had its chance.
    if (plan.relaunchOurselves) {
      setImmediate(() =>
        electronAutoUpdater.removeListener('before-quit-for-update', relaunchAfterInstall),
      );
    }
  }
  return true;
}
