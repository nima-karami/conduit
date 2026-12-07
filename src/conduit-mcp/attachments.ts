import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { MAX_ATTACHMENTS } from '../contracts/link-protocol';
import { imageMime, mediaKindForPath } from '../media-kind';
import { printableName } from '../network/addresses';
import { isDenied } from '../network/fs-deny';
import { isInsideRoot, realPathLeaf } from '../path-guard';
import { type Result, toolError } from './types';

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_MESSAGE_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_REMOTE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export { MAX_ATTACHMENTS } from '../contracts/link-protocol';
export const ATTACHMENT_NAME_MAX = 200;
export const TEXT_PAGE_BYTES = 64 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export interface AttachmentSender {
  home: string;
  roots: readonly string[];
}
export type AttachmentScope = 'session' | 'guest';

export interface AttachmentSnapshot {
  name: string;
  mime: string;
  data: Uint8Array;
  sha256: string;
}
interface AttachmentStat {
  size: number;
  isFile: boolean;
  nlink: number;
  dev: number;
  ino: number;
}

interface AttachmentFile {
  stat(): Promise<AttachmentStat>;
  read(limit: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

export interface AttachmentFs {
  stat(p: string): Promise<AttachmentStat>;
  open(p: string): Promise<AttachmentFile>;
}

const statOf = (st: fs.Stats): AttachmentStat => ({
  size: st.size,
  isFile: st.isFile(),
  nlink: st.nlink,
  dev: st.dev,
  ino: st.ino,
});

export const nodeAttachmentFs: AttachmentFs = {
  stat: async (p) => statOf(await fs.promises.stat(p)),
  async open(p) {
    const file = await fs.promises.open(
      p,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
    );
    return {
      stat: async () => statOf(await file.stat()),
      async read(limit) {
        const data = Buffer.alloc(limit);
        let offset = 0;
        while (offset < data.length) {
          const { bytesRead } = await file.read(data, offset, data.length - offset, null);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        return data.subarray(0, offset);
      },
      close: () => file.close(),
    };
  },
};

type Fail = { ok: false; error: ReturnType<typeof toolError> };
const fail = (code: Parameters<typeof toolError>[0], message: string): Fail => ({
  ok: false,
  error: toolError(code, message),
});
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function guestAttachmentsBlockedAtHome(
  sessionHome: string,
  realUserHome = realPathLeaf(homedir()),
): boolean {
  return path.relative(realUserHome, realPathLeaf(sessionHome)) === '';
}

/**
 * Snapshot at send time, confined to the sender's roots. The order is fixed (plan Contracts,
 * attachments.ts) and the bytes come from the realpath that was checked (ADR 0005).
 */
export async function snapshotAttachment(
  sender: AttachmentSender,
  rawPath: string,
  afs: AttachmentFs = nodeAttachmentFs,
  scope: AttachmentScope = 'session',
): Promise<Result<AttachmentSnapshot>> {
  const abs = path.resolve(sender.home, rawPath);
  let roots = [sender.home, ...sender.roots];
  if (scope === 'guest') {
    const userHome = homedir();
    const realUserHome = realPathLeaf(userHome);
    if (guestAttachmentsBlockedAtHome(sender.home, realUserHome))
      return fail(
        'path_outside_roots',
        'Sessions opened in the OS home directory cannot attach files to guest messages',
      );
    roots = roots.filter(
      (root) => !isInsideRoot(userHome, root) && !isInsideRoot(realUserHome, realPathLeaf(root)),
    );
  }
  const root = roots.find((r) => isInsideRoot(abs, r));
  if (root === undefined) return fail('path_outside_roots', `${rawPath} is outside your roots`);
  const real = realPathLeaf(abs);
  const realRoot = realPathLeaf(root);
  if (!isInsideRoot(real, realRoot))
    return fail('path_outside_roots', `${rawPath} resolves outside your roots`);
  if (scope === 'guest' && (isDenied(abs) || isDenied(real)))
    return fail('path_unreadable', `${rawPath} is not available for guest attachments`);
  const name = path.basename(abs);
  if (!printableName(name, ATTACHMENT_NAME_MAX))
    return fail('path_unreadable', 'Invalid attachment name');
  try {
    const selected = await afs.stat(real);
    if (!selected.isFile) return fail('path_unreadable', `${rawPath} is not a readable file`);
    if (selected.size > MAX_ATTACHMENT_BYTES) return fail('too_large', `${rawPath} is over 10 MB`);
    const file = await afs.open(real);
    try {
      // See conduit-network §6.8 for the attachment confinement residual.
      const opened = await file.stat();
      const confined = realPathLeaf(abs);
      if (
        !opened.isFile ||
        opened.dev !== selected.dev ||
        opened.ino !== selected.ino ||
        path.relative(real, confined) !== '' ||
        !isInsideRoot(confined, realRoot)
      )
        return fail('path_unreadable', `${rawPath} changed before it could be attached`);
      if (scope === 'guest' && opened.nlink !== 1)
        return fail('path_unreadable', `${rawPath} is a multiply linked file`);
      if (opened.size > MAX_ATTACHMENT_BYTES) return fail('too_large', `${rawPath} is over 10 MB`);
      const data = await file.read(opened.size + 1);
      if (data.byteLength > opened.size)
        return fail('too_large', `${rawPath} grew while being attached`);
      return { ok: true, value: snapshotBytes(name, data) };
    } finally {
      await file.close();
    }
  } catch (error) {
    return fail('path_unreadable', `${rawPath}: ${messageOf(error)}`);
  }
}

function snapshotBytes(name: string, data: Uint8Array): AttachmentSnapshot {
  return {
    name,
    mime: mimeFor(name, data),
    data,
    sha256: createHash('sha256').update(data).digest('hex'),
  };
}

export function decodePickedAttachments(raw: unknown): AttachmentSnapshot[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS) return null;
  const snapshots: AttachmentSnapshot[] = [];
  let total = 0;
  for (const file of raw) {
    if (
      typeof file?.name !== 'string' ||
      !printableName(file.name, ATTACHMENT_NAME_MAX) ||
      file.name === '.' ||
      file.name === '..' ||
      /[\\/]/.test(file.name) ||
      typeof file.base64 !== 'string' ||
      file.base64.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4
    )
      return null;
    const data = Buffer.from(file.base64, 'base64');
    total += data.byteLength;
    if (
      data.byteLength > MAX_ATTACHMENT_BYTES ||
      total > MAX_MESSAGE_ATTACHMENT_BYTES ||
      data.toString('base64') !== file.base64
    )
      return null;
    snapshots.push(snapshotBytes(file.name, data));
  }
  return snapshots;
}

const TEXT_MIME: Readonly<Record<string, string>> = {
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.csv': 'text/csv',
};
const PLAIN_TEXT_EXTS = new Set([
  '.txt',
  '.log',
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.ini',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.rs',
  '.go',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.java',
  '.kt',
  '.rb',
  '.php',
  '.sh',
  '.ps1',
  '.sql',
  '.diff',
  '.patch',
]);

function isUtf8Text(data: Uint8Array): boolean {
  if (data.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

export function mimeFor(name: string, data: Uint8Array): string {
  const dot = name.lastIndexOf('.');
  const ext = dot < 0 ? '' : name.slice(dot).toLowerCase();
  if (mediaKindForPath(name) === 'image') return imageMime(ext);
  const known = TEXT_MIME[ext] ?? (PLAIN_TEXT_EXTS.has(ext) ? 'text/plain' : undefined);
  if (known) return known;
  return isUtf8Text(data) ? 'text/plain' : 'application/octet-stream';
}

/** A UTF-8 character has at most 3 continuation bytes. */
const MAX_CONTINUATION = 3;

/**
 * One page ending on a UTF-8 character boundary, so a page never splits a character. Bytes that
 * are not UTF-8 have no boundary to find: the cut stays at the page size, so paging always moves.
 */
export function textPage(
  data: Uint8Array,
  offset: number,
): { text: string; nextOffset: number | null } {
  if (offset >= data.length) return { text: '', nextOffset: null };
  const full = Math.min(data.length, offset + TEXT_PAGE_BYTES);
  let end = full;
  const floor = Math.max(offset + 1, full - MAX_CONTINUATION);
  while (end < data.length && end > floor && (data[end] & 0xc0) === 0x80) end -= 1;
  if (end < data.length && (data[end] & 0xc0) === 0x80) end = full;
  return {
    text: new TextDecoder('utf-8').decode(data.subarray(offset, end)),
    nextOffset: end >= data.length ? null : end,
  };
}
