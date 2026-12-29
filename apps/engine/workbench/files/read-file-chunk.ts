import type { BigIntStats } from 'node:fs';
import { type FileHandle, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  DOWNLOAD_CHUNK_BYTES,
  type DownloadChunk,
  type DownloadChunkResult,
  type DownloadFailure,
} from '@conduit/workspace/contracts/download';
import { FILE_UPLOAD_LIMIT } from '@conduit/workspace/contracts/upload';
import { NO_ACCESS, type Reach } from '../reach';

const denied = { ok: false, code: 'access', error: NO_ACCESS } as const;
const changed = { ok: false, code: 'changed', error: 'The file changed.' } as const;
const invalid = (error: string): DownloadFailure => ({ ok: false, code: 'invalid', error });

const versionOf = ({ dev, ino, size, mtimeNs, ctimeNs }: BigIntStats) =>
  [dev, ino, size, mtimeNs, ctimeNs].map((n) => n.toString(36)).join('.');

export async function readFileChunk(
  reach: Reach,
  request: DownloadChunk,
  /** Who may only look has no downloads, and gets the parts of what opening the file would show them whole. */
  opening?: { reach: Reach; longest: number },
): Promise<DownloadChunkResult> {
  const { path: fileName, offset, version } = request;
  if (
    !path.isAbsolute(fileName) ||
    fileName.includes('\0') ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (offset > 0 && !version)
  )
    return invalid('This file or range cannot be downloaded.');

  let file: FileHandle;
  let from = reach;
  let longest = Number.POSITIVE_INFINITY;
  try {
    if (opening && !(await reach.opens(fileName))) ({ reach: from, longest } = opening);
    file = await from.open(fileName, 'person', 1);
  } catch (error) {
    if (error instanceof Error && error.message === NO_ACCESS) return denied;
    if (version) return changed;
    return invalid('Could not open this file for download.');
  }
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile()) return invalid('Only regular files can be downloaded.');
    if (info.size > longest) return denied;
    const actualVersion = versionOf(info);
    if (version && version !== actualVersion) return changed;
    if (info.size > BigInt(FILE_UPLOAD_LIMIT))
      return { ok: false, code: 'too-large', error: 'Files can be up to 2 GiB.' };
    const size = Number(info.size);
    if (offset > size) return invalid('This part is outside the file.');
    const data = Buffer.allocUnsafe(Math.min(DOWNLOAD_CHUNK_BYTES, size - offset));
    let filled = 0;
    while (filled < data.length) {
      const { bytesRead } = await file.read(data, filled, data.length - filled, offset + filled);
      if (!bytesRead) return changed;
      filled += bytesRead;
    }
    if (!(await from.opens(fileName))) return denied;
    const named = await stat(fileName, { bigint: true }).catch(() => null);
    if (
      !named ||
      actualVersion !== versionOf(named) ||
      actualVersion !== versionOf(await file.stat({ bigint: true }))
    )
      return changed;
    return { ok: true, version: actualVersion, size, base64: data.toString('base64') };
  } catch {
    return invalid('Could not read this file for download.');
  } finally {
    // What was read is already checked.
    await file.close().catch(() => {});
  }
}
