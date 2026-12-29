// The engine's own trash: it has no Electron, and a remote client's delete must be as safe as a local one.
// Nothing here ever deletes for good. A file that can't be moved to a trash stays, and the caller hears why.
import {
  access,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { execFile } from '@conduit/node-support/start-process';
import { powershellEnv } from '../../windows-powershell';

export interface TrashIo {
  platform: NodeJS.Platform;
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  uid: number;
  /** macOS 14's own command. */
  macTool: string;
  now(): Date;
  deviceOf(path: string): Promise<number>;
  /** Rejects unless the program ends with 0. */
  run(file: string, args: string[], env: Record<string, string>): Promise<void>;
}

const RUN_MS = 60_000;
export const systemTrashIo = (): TrashIo => ({
  platform: process.platform,
  home: homedir(),
  env: process.env,
  uid: process.getuid?.() ?? 0,
  macTool: '/usr/bin/trash',
  now: () => new Date(),
  deviceOf: async (p) => (await stat(p)).dev,
  run: (file, args, env) =>
    new Promise((resolve, reject) => {
      const options = { env: { ...powershellEnv(), ...env }, windowsHide: true, timeout: RUN_MS };
      execFile(file, args, options, (error, _out, stderr) => {
        if (!error) resolve();
        // execFile's own message repeats the whole command line.
        else reject(new Error(stderr.trim().slice(0, 500) || 'The system could not trash it'));
      });
    }),
});

const isCode = (error: unknown, code: string) =>
  error instanceof Error && 'code' in error && error.code === code;
const exists = (p: string) =>
  lstat(p).then(
    () => true,
    (error: unknown) => {
      if (isCode(error, 'ENOENT')) return false;
      throw error;
    },
  );
const numbered = (name: string, n: number) => {
  if (n === 1) return name;
  const { name: stem, ext } = path.parse(name);
  return `${stem} ${n}${ext}`;
};

/**
 * Windows deletes for good, without asking, where a drive keeps no Recycle Bin or the item doesn't fit in it.
 * So the script checks for that first. The path arrives in the environment, never in the script's text.
 */
const RECYCLE = `
$ErrorActionPreference = 'Stop'
$target = $env:CONDUIT_TRASH_PATH
$item = Get-Item -LiteralPath $target -Force
$root = [IO.Path]::GetPathRoot($item.FullName)
if ($root.StartsWith('\\\\') -or ([IO.DriveInfo]$root).DriveType -ne 'Fixed') { throw 'This drive has no Recycle Bin' }
$bin = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket'
$policy = 'Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer'
foreach ($hive in 'HKCU:', 'HKLM:') {
  $rule = Get-ItemProperty -LiteralPath (Join-Path $hive $policy) -ErrorAction SilentlyContinue
  if ($rule -and $rule.NoRecycleFiles -eq 1) { throw 'The Recycle Bin is turned off' }
}
$volume = [regex]::Match((mountvol $root /L), '\\{[0-9a-fA-F-]+\\}').Value
$set = Get-ItemProperty -LiteralPath (Join-Path 'HKCU:' (Join-Path $bin ('Volume\\' + $volume))) -ErrorAction SilentlyContinue
if ($set -and $set.NukeOnDelete -eq 1) { throw 'The Recycle Bin is turned off for this drive' }
if ($set -and $set.MaxCapacity) {
  $size = if ($item.PSIsContainer) { (Get-ChildItem -LiteralPath $target -Recurse -Force -File | Measure-Object Length -Sum).Sum } else { $item.Length }
  if ($size -gt [long]$set.MaxCapacity * 1MB) { throw 'This is too big for the Recycle Bin' }
}
Add-Type -AssemblyName Microsoft.VisualBasic
$fs = [Microsoft.VisualBasic.FileIO.FileSystem]
if ($item.PSIsContainer) { $fs::DeleteDirectory($target, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException') }
else { $fs::DeleteFile($target, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException') }
`;

const SLOW_MS = 3000;
/** Tells of a step that takes long while it still runs: one that hangs can end with the engine. */
export function tellSlowTrash(
  trash: (target: string) => Promise<void>,
  tell: (msg: string, ms: number) => void,
): typeof trash {
  return async (target) => {
    const from = performance.now();
    const timer = setTimeout(() => tell('trash slow', SLOW_MS), SLOW_MS);
    try {
      await trash(target);
    } finally {
      clearTimeout(timer);
      const ms = Math.round(performance.now() - from);
      if (ms >= SLOW_MS) tell('slow trash ended', ms);
    }
  };
}

export function createTrash(io: TrashIo): (target: string) => Promise<void> {
  const system = path.win32.join(io.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const powershell = path.win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

  async function deviceNear(p: string): Promise<number> {
    try {
      return await io.deviceOf(p);
    } catch (error) {
      if (!isCode(error, 'ENOENT') || path.dirname(p) === p) throw error;
      return deviceNear(path.dirname(p));
    }
  }

  /** https://specifications.freedesktop.org/trash-spec/: the home trash, else the drive's own. */
  async function linuxTrash(folder: string): Promise<{ trash: string; top: string | null }> {
    const { XDG_DATA_HOME: data } = io.env;
    const share = data && path.isAbsolute(data) ? data : path.join(io.home, '.local', 'share');
    const own = path.join(share, 'Trash');
    const device = await io.deviceOf(folder);
    if ((await deviceNear(own)) === device) return { trash: own, top: null };

    let top = folder;
    while (path.dirname(top) !== top && (await io.deviceOf(path.dirname(top))) === device)
      top = path.dirname(top);
    const shared = path.join(top, '.Trash');
    const found = (await exists(shared)) ? await lstat(shared) : null;
    // Without the sticky bit, anyone who writes there could take the file.
    const usable = found?.isDirectory() && (found.mode & 0o1000) !== 0;
    const trash = usable ? path.join(shared, `${io.uid}`) : path.join(top, `.Trash-${io.uid}`);
    if ((await exists(trash)) && !(await lstat(trash)).isDirectory())
      throw new Error('The trash on this drive is not a folder');
    return { trash, top };
  }

  async function toLinuxTrash(folder: string, name: string): Promise<void> {
    const { trash, top } = await linuxTrash(folder);
    const [files, info] = [path.join(trash, 'files'), path.join(trash, 'info')];
    for (const p of [trash, files, info]) await mkdir(p, { recursive: true, mode: 0o700 });
    const from = path.join(folder, name);
    const shown = (top ? path.relative(top, from) : from).split('/').map(encodeURIComponent);
    const now = io.now();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString();
    const note = `[Trash Info]\nPath=${shown.join('/')}\nDeletionDate=${local.slice(0, 19)}\n`;

    for (let n = 1; ; n++) {
      const kept = numbered(name, n);
      const noteFile = path.join(info, `${kept}.trashinfo`);
      try {
        // Making the note is what claims the name: of two deletes at once, one gets EEXIST.
        await (await open(noteFile, 'wx', 0o600)).close();
      } catch (error) {
        if (isCode(error, 'EEXIST')) continue;
        throw error;
      }
      try {
        if (await exists(path.join(files, kept))) {
          await unlink(noteFile);
          continue;
        }
        await writeFile(noteFile, note);
        await rename(from, path.join(files, kept));
        return;
      } catch (error) {
        await unlink(noteFile);
        throw error;
      }
    }
  }

  const claimed = new Set<string>();
  async function toMacTrash(target: string): Promise<void> {
    const tool = await access(io.macTool).then(
      () => true,
      () => false,
    );
    if (tool) return io.run(io.macTool, [target], {});
    const trash = path.join(io.home, '.Trash');
    if ((await io.deviceOf(path.dirname(target))) !== (await deviceNear(trash)))
      throw new Error('This drive has no trash Conduit can use');
    await mkdir(trash, { recursive: true, mode: 0o700 });
    const name = path.basename(target);
    for (let n = 1; ; n++) {
      const kept = numbered(name, n);
      if (claimed.has(kept)) continue;
      // A rename replaces what is there. Looking before the claim would miss a delete that ends in between.
      claimed.add(kept);
      try {
        if (await exists(path.join(trash, kept))) continue;
        return await rename(target, path.join(trash, kept));
      } finally {
        claimed.delete(kept);
      }
    }
  }

  return async (target) => {
    if (io.platform === 'win32')
      return io.run(
        powershell,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', RECYCLE],
        { CONDUIT_TRASH_PATH: target },
      );
    if (io.platform === 'darwin') return toMacTrash(target);
    await lstat(target);
    // The folder is resolved and the item is not: deleting a link must not touch what it points to.
    await toLinuxTrash(await realpath(path.dirname(target)), path.basename(target));
  };
}
