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
import { powershellEnv } from '../windows-powershell';

export class UnsafePrivateStorage extends Error {}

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

export function checkWindowsStorage(
  data: string,
  files: string[],
  purpose: string,
  repair: 'none' | 'folder' | 'all' = 'none',
) {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new Error('Windows SystemRoot is required to check Engine access');
  try {
    execFileSync(
      join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', windowsPrivateStorage],
      {
        env: {
          ...powershellEnv(),
          CONDUIT_PRIVATE_DIRECTORY: resolve(data),
          CONDUIT_PRIVATE_FILES: JSON.stringify(files),
          CONDUIT_REPAIR_PRIVATE_STORAGE: repair,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 10_000,
        windowsHide: true,
      },
    );
  } catch (error) {
    if (error instanceof Error && 'status' in error && error.status === 3)
      throw new UnsafePrivateStorage(`Engine ${purpose} requires owner-only Windows ACLs`);
    const said = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : '';
    throw new Error(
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
