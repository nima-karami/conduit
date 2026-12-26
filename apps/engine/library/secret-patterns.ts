import { createHash } from 'node:crypto';
import {
  type FileChange,
  LIBRARY_CHANGE_BYTES,
  LIBRARY_FILE_BYTES,
} from '@conduit/protocol/network/library';
import { hasSecretBytes, safeLibraryPath } from '@conduit/protocol/network/library-policy';

export function blobId(data: Buffer) {
  return createHash('sha256').update(`blob ${data.length}\0`).update(data).digest('hex');
}
export function contentOf(data: Buffer) {
  const text = data.toString();
  return !text.includes('\0') && Buffer.from(text).equals(data)
    ? { text }
    : { base64: data.toString('base64') };
}
export function blockedFile(files: FileChange[]) {
  let total = 0;
  for (const f of files) {
    for (const path of f.kind === 'rename' ? [f.from, f.to] : [f.path])
      if (!safeLibraryPath(path)) return path;
    if (f.kind === 'put') {
      const data =
        'text' in f.content ? Buffer.from(f.content.text) : Buffer.from(f.content.base64, 'base64');
      total += data.length;
      if (data.length > LIBRARY_FILE_BYTES || total > LIBRARY_CHANGE_BYTES || hasSecretBytes(data))
        return f.path;
    }
  }
}
