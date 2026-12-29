import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { execFile } from '@conduit/node-support/start-process';
import { reconnectDelay } from '@conduit/protocol/reconnect';
import { powershellEnv } from '../windows-powershell';

/** The log leaves out an error's text, so the code is what tells one of these from another there. */
class StorageError extends Error {
  constructor(
    readonly code: 'STORAGE_UNSAFE' | 'STORAGE_CHECK_FAILED' | 'STORAGE_CHECK_TIMED_OUT',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
export class UnsafePrivateStorage extends StorageError {
  constructor(message: string) {
    super('STORAGE_UNSAFE', message);
  }
}
/** Out of time says nothing about who may open it: closed for now, and worth another check. */
export function storageCheckTimedOut(error: unknown) {
  const timedOut = (e: unknown) =>
    e instanceof StorageError && e.code === 'STORAGE_CHECK_TIMED_OUT';
  return timedOut(error) || (error instanceof Error && timedOut(error.cause));
}

function owned(path: string, directory: boolean, purpose: string) {
  const stat = lstatSync(path);
  if (
    (directory ? !stat.isDirectory() : !stat.isFile()) ||
    (process.platform !== 'win32' && stat.uid !== process.getuid?.())
  )
    throw new UnsafePrivateStorage(`Unsafe Engine ${purpose} storage`);
  return stat;
}

export function ownerOnly(path: string, directory: boolean, purpose: string) {
  const stat = owned(path, directory, purpose);
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
    throw new UnsafePrivateStorage(`Unsafe Engine ${purpose} storage`);
}

export function repairPrivateStorage(path: string, directory: boolean, purpose: string) {
  const stat = owned(path, directory, purpose);
  if (!directory && stat.nlink !== 1)
    throw new UnsafePrivateStorage(`Unsafe Engine ${purpose} storage`);
  if (process.platform === 'win32') {
    if (directory) checkWindowsStorage(path, [], purpose, 'folder');
    else checkWindowsStorage(dirname(path), [basename(path)], purpose, 'all');
    return;
  }
  const mode = directory ? 0o700 : 0o600;
  if ((stat.mode & 0o777) !== mode) chmodSync(path, mode);
}

const windowsPrivateStorage = String.raw`
$ErrorActionPreference = 'Stop'
$folder = $env:CONDUIT_PRIVATE_DIRECTORY
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$sid = $identity.User.Value
$trusted = @($sid, 'S-1-5-18', 'S-1-5-32-544')
$repair = $env:CONDUIT_REPAIR_PRIVATE_STORAGE
function Assert-PrivateStorage($path, $mayRepair) {
  $item = Get-Item -LiteralPath $path -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    exit 3
  }
  $acl = Get-Acl -LiteralPath $path
  $sidType = [Security.Principal.SecurityIdentifier]
  # What an administrator's own programs create can belong to the Administrators group.
  if ($acl.GetOwner($sidType).Value -notin $trusted) {
    exit 3
  }
  $loose = !$acl.AreAccessRulesCanonical
  $readable = $false
  foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
    if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted) {
      $loose = $true
    }
    if (($rule.IdentityReference.Value -eq $sid -or $principal.IsInRole($rule.IdentityReference)) -and
        ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0 -and
        ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData)) {
      if ($rule.AccessControlType -eq 'Deny') { $loose = $true }
      else { $readable = $true }
    }
  }
  if (!$loose -and $readable) { return }
  if (!$mayRepair) { exit 3 }
  $owner = [Security.Principal.SecurityIdentifier]::new($sid)
  $inherit = [Security.AccessControl.InheritanceFlags]::None
  if ($item.PSIsContainer) {
    $private = [Security.AccessControl.DirectorySecurity]::new()
    $inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
  } else {
    $private = [Security.AccessControl.FileSecurity]::new()
  }
  $private.SetOwner($owner)
  $private.SetAccessRuleProtection($true, $false)
  foreach ($id in $trusted) {
    $person = [Security.Principal.SecurityIdentifier]::new($id)
    $private.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
      $person, 'FullControl', $inherit, 'None', 'Allow'
    ))
  }
  Set-Acl -LiteralPath $path -AclObject $private
}
Assert-PrivateStorage $folder ($repair -in 'folder', 'all')
foreach ($name in ($env:CONDUIT_PRIVATE_FILES | ConvertFrom-Json)) {
  $path = Join-Path $folder $name
  if (Test-Path -LiteralPath $path) { Assert-PrivateStorage $path ($repair -eq 'all') }
}
`;

// The engine answers nobody during a check, and the app waits 20 s for its first answer (APP_HELLO_TIMEOUT_MS).
const CHECK_LIMIT_MS = 10_000;
const SLOW_START_LIMIT_MS = 60_000;

function windowsPowershell() {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot)
    throw new StorageError(
      'STORAGE_CHECK_FAILED',
      'Windows SystemRoot is required to check Engine access',
    );
  return join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * After a check that ran out of time: waits until PowerShell is quick enough for another one, without
 * holding up the engine. Decides nothing about access. An abort ends the wait.
 */
export async function windowsCheckReady(signal: AbortSignal) {
  for (let attempt = 0; !signal.aborted; attempt++) {
    // An abort ends the wait early.
    await wait(reconnectDelay(attempt), undefined, { signal, ref: false }).catch(() => {});
    if (signal.aborted) return;
    const from = performance.now();
    try {
      // Get-Acl, because loading its module is part of what is slow the first time.
      await promisify(execFile)(
        windowsPowershell(),
        ['-NoProfile', '-NonInteractive', '-Command', 'Get-Acl -LiteralPath $env:SystemRoot'],
        { env: powershellEnv(), signal, timeout: SLOW_START_LIMIT_MS, windowsHide: true },
      );
    } catch (error) {
      if (error instanceof Error && 'killed' in error && error.killed) continue;
      // Any other failure is quick, and the check itself has to report it.
      return;
    }
    if (performance.now() - from < CHECK_LIMIT_MS) return;
  }
}

export function checkWindowsStorage(
  data: string,
  files: string[],
  purpose: string,
  repair: 'none' | 'folder' | 'all' = 'none',
) {
  const powershell = windowsPowershell();
  try {
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', windowsPrivateStorage], {
      env: {
        ...powershellEnv(),
        CONDUIT_PRIVATE_DIRECTORY: resolve(data),
        CONDUIT_PRIVATE_FILES: JSON.stringify(files),
        CONDUIT_REPAIR_PRIVATE_STORAGE: repair,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: CHECK_LIMIT_MS,
      windowsHide: true,
    });
  } catch (error) {
    if (error instanceof Error && 'status' in error && error.status === 3)
      throw new UnsafePrivateStorage(`Engine ${purpose} requires owner-only Windows ACLs`);
    if (error instanceof Error && 'code' in error && error.code === 'ETIMEDOUT')
      throw new StorageError(
        'STORAGE_CHECK_TIMED_OUT',
        `Windows took too long to check who may open Engine ${purpose}`,
        { cause: error },
      );
    const said = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : '';
    throw new StorageError(
      'STORAGE_CHECK_FAILED',
      `Windows could not check who may open Engine ${purpose}${said && `: ${said.slice(0, 300)}`}`,
      { cause: error },
    );
  }
}

/** Makes the folder private, then refuses a file in it that isn't. Off Windows the caller checks the file. */
export function repairFolderAndCheckFiles(dir: string, files: string[], purpose: string) {
  if (process.platform !== 'win32') return repairPrivateStorage(dir, true, purpose);
  owned(dir, true, purpose);
  // One run for both, because starting PowerShell takes most of a second on a busy computer.
  checkWindowsStorage(dir, files, purpose, 'folder');
}

/** A database only this computer's user can read, in a folder of its own. */
export function openPrivateDatabase(dir: string, name: string, purpose: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Windows ignores the mode, so a new folder has whatever rights its parent hands down.
  if (process.platform === 'win32')
    repairFolderAndCheckFiles(
      dir,
      [name, name + '-wal', name + '-shm', name + '-journal'],
      purpose,
    );
  ownerOnly(dir, true, purpose);
  const path = join(dir, name);
  if (lstatSync(path, { throwIfNoEntry: false })) ownerOnly(path, false, purpose);
  closeSync(
    openSync(path, constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600),
  );
  ownerOnly(path, false, purpose);
  return new DatabaseSync(path);
}

/** SQLITE_CORRUPT and SQLITE_NOTADB. A file that is only locked, or can't be read, is not damaged. */
export function damagedDatabase(error: unknown) {
  return (
    error instanceof Error &&
    'errcode' in error &&
    typeof error.errcode === 'number' &&
    [11, 26].includes(error.errcode & 0xff)
  );
}
function isWhole(db: DatabaseSync) {
  try {
    return db.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok';
  } catch (error) {
    if (damagedDatabase(error)) return false;
    throw error;
  }
}
/** For what the engine can do without: a damaged file is set aside, and a new one takes its place. */
export function openReplaceableDatabase(
  dir: string,
  name: string,
  purpose: string,
  damaged: () => void,
  damagedName = name.replace(/(?=\.\w+$)/, '.damaged'),
) {
  const db = openPrivateDatabase(dir, name, purpose);
  let whole = false;
  try {
    whole = isWhole(db);
  } catch (error) {
    db.close();
    throw error;
  }
  if (whole) return db;
  db.close();
  const path = join(dir, name);
  renameSync(path, join(dir, damagedName));
  // SQLite itself takes away a journal beside an empty database.
  damaged();
  return openPrivateDatabase(dir, name, purpose);
}
