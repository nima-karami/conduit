import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RefusalReason } from '@conduit/workspace/contracts/library';
import { validRelative } from '@conduit/workspace/library/library-path';
import { isInsideRoot } from '@conduit/workspace/path-guard';
import { placeOf } from '@conduit/workspace/place';
import { neverServedReason } from './never-served';

type Refused = { ok: false; reason: RefusalReason };
type Resolved = { ok: true; abs: string; real: string; stat: fs.Stats };
const refuse = (reason: RefusalReason): Refused => ({ ok: false, reason });
const samePath = (a: string, b: string): boolean => isInsideRoot(a, b) && isInsideRoot(b, a);

export function resolveInSource(
  root: string,
  rel: string,
  structuralHeading = false,
): Resolved | Refused {
  if (rel && !validRelative(rel)) return refuse('traversal');
  const abs = path.join(root, rel);
  if (!isInsideRoot(abs, root)) return refuse('traversal');
  const permitted = (target: string) =>
    !neverServedReason(target, root) ||
    (structuralHeading && target === abs && !neverServedReason(path.join(target, 'skills'), root));
  if (!permitted(abs)) return refuse('never_served');
  const real = placeOf(abs);
  if (real === null) return refuse('absent');
  if (!isInsideRoot(real, root)) return refuse('symlink_out');
  if (!permitted(real)) return refuse('never_served');
  try {
    const stat = fs.statSync(real);
    if (structuralHeading && (!samePath(abs, real) || !stat.isDirectory())) return refuse('absent');
    return stat.isFile() || stat.isDirectory() ? { ok: true, abs, real, stat } : refuse('absent');
  } catch {
    return refuse('absent');
  }
}

export function openConfined(
  checked: Resolved,
): { ok: true; fd: number; stat: fs.Stats } | Refused {
  if (!checked.stat.isFile()) return refuse('absent');
  let fd: number | undefined;
  try {
    fd = fs.openSync(checked.abs, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const opened =
      process.platform === 'linux' ? fs.realpathSync(`/proc/self/fd/${fd}`) : placeOf(checked.abs);
    const stat = fs.fstatSync(fd);
    if (opened === null || !samePath(opened, checked.real)) return refuse('symlink_out');
    if (!stat.isFile()) return refuse('absent');
    if (process.platform !== 'linux') {
      const current = fs.statSync(opened);
      if (current.dev !== stat.dev || current.ino !== stat.ino) return refuse('symlink_out');
    }
    const result = { ok: true as const, fd, stat };
    fd = undefined;
    return result;
  } catch {
    return refuse('absent');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function readPrefix(fd: number, bytes: number): Buffer {
  const buffer = Buffer.alloc(bytes);
  let count = 0;
  while (count < bytes) {
    const read = fs.readSync(fd, buffer, count, bytes - count, count);
    if (!read) break;
    count += read;
  }
  return buffer.subarray(0, count);
}
