import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_MESSAGE_ATTACHMENT_BYTES,
} from '../src/conduit-mcp/attachments';
import type { PickedAttachmentBytes } from '../src/contracts/server-protocol';
import { printableName } from '../src/network/addresses';
import type { ComposePickerResult } from '../src/protocol';

const LIFETIME_MS = 5 * 60_000;

interface Snapshot extends PickedAttachmentBytes {
  bytes: number;
  expiresAt: number;
}

/** This only receives paths from the native dialog. Snapshot now so a later path change cannot change what a token sends. */
async function readSelection(selected: string, budget: number) {
  const name = basename(selected);
  if (!printableName(name, 256) || /[\\/]/.test(name))
    throw new Error('Choose a file with a printable name.');
  const resolved = await realpath(selected);
  const original = await stat(resolved);
  if (!original.isFile()) throw new Error('Choose a readable file.');
  const limit = Math.min(MAX_ATTACHMENT_BYTES, budget);
  if (original.size > limit)
    throw new Error('The selected files exceed the attachment size limit.');
  const file = await open(
    resolved,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const current = await file.stat();
    if (!current.isFile() || original.dev !== current.dev || original.ino !== current.ino)
      throw new Error('The selected file changed before it could be attached.');
    if (current.size > limit)
      throw new Error('The selected files exceed the attachment size limit.');
    const data = Buffer.alloc(current.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, null);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > current.size)
      throw new Error('The selected files exceed the attachment size limit.');
    return { name, base64: data.subarray(0, offset).toString('base64'), bytes: offset };
  } finally {
    await file.close();
  }
}

export function createComposeAttachmentPicker(now = Date.now) {
  const tokens = new Map<string, Snapshot>();
  let selecting = false;

  return {
    async pick(keep: unknown, pickPaths: () => Promise<string[]>): Promise<ComposePickerResult> {
      if (selecting) return { ok: false, message: 'A file picker is already open.' };
      if (!Array.isArray(keep) || keep.length > MAX_ATTACHMENTS)
        return { ok: false, message: 'Invalid attachment selection.' };
      const retained = new Set(keep);
      for (const [token, file] of tokens) {
        if (file.expiresAt <= now() || !retained.has(token)) tokens.delete(token);
      }
      selecting = true;
      try {
        const paths = await pickPaths();
        if (tokens.size + paths.length > MAX_ATTACHMENTS)
          return { ok: false, message: `Choose up to ${MAX_ATTACHMENTS} attachments.` };

        let budget = MAX_MESSAGE_ATTACHMENT_BYTES;
        for (const file of tokens.values()) budget -= file.bytes;
        const picked = [];
        for (const pathname of paths) {
          const snapshot = await readSelection(pathname, budget);
          budget -= snapshot.bytes;
          picked.push(snapshot);
        }
        const expiresAt = now() + LIFETIME_MS;
        for (const file of picked) {
          const token = randomUUID();
          tokens.set(token, { ...file, expiresAt });
          const expire = setTimeout(() => tokens.delete(token), LIFETIME_MS);
          expire.unref();
        }
        return {
          ok: true,
          files: [...tokens].map(([token, file]) => ({ token, name: file.name })),
        };
      } catch {
        return {
          ok: false,
          message: 'Choose up to five readable files, under 10 MB each and 25 MB total.',
        };
      } finally {
        selecting = false;
      }
    },

    take(raw: unknown): PickedAttachmentBytes[] | null {
      if (raw === undefined) return [];
      if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS || new Set(raw).size !== raw.length)
        return null;
      const files: PickedAttachmentBytes[] = [];
      for (const token of raw) {
        const file = typeof token === 'string' ? tokens.get(token) : undefined;
        if (!file || file.expiresAt <= now()) return null;
        files.push({ name: file.name, base64: file.base64 });
      }
      for (const token of raw) tokens.delete(token);
      return files;
    },
  };
}
