/** Base64 and the workbench reply fit in one 256 KiB frame. */
export const DOWNLOAD_CHUNK_BYTES = 180 * 1024;
export const DOWNLOAD_READ_AHEAD = 4;
/** Of the images and PDFs one window opens, together. Beside the parts of its downloads. */
export const FILE_PARTS_AT_ONCE = 8;
/** A smaller image or PDF comes whole: in parts it takes a trip more. */
export const FILE_PARTS_FROM_BYTES = 4 * 1024 * 1024;

/** The start of an image or PDF that comes in parts. `readFileChunk` brings the rest. */
export interface FirstPart {
  version: string;
  size: number;
  base64: string;
}

export interface DownloadChunk {
  path: string;
  offset: number;
  /** Reuse the version from the first chunk for the rest of this download. */
  version?: string;
}

export type DownloadFailure = {
  ok: false;
  code: 'access' | 'changed' | 'invalid' | 'offline' | 'too-large';
  error: string;
};

export type DownloadChunkResult =
  | { ok: true; version: string; size: number; base64: string }
  | DownloadFailure;

export type ReadFileChunk = (request: DownloadChunk) => Promise<DownloadChunkResult>;

export type DesktopDownloadRequest =
  | { op: 'start'; name: string; size: number }
  | { op: 'write'; id: string; base64: string }
  | { op: 'finish' | 'cancel'; id: string };

export type DesktopDownload = (
  request: DesktopDownloadRequest,
) => Promise<{ ok: true; id?: string } | { ok: false; error?: string }>;

/** A name usable on the receiving computer, even when it came from a different OS. */
export function safeDownloadName(path: string): string {
  const replaced = (path.split(/[\\/]/).at(-1) ?? '')
    .slice(0, 512)
    .replace(/[<>:"|?*\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '_')
    .trim()
    .replace(/[. ]+$/, '');
  if (!replaced) return 'download';
  const reserved = /^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(
    replaced,
  );
  const safe = Array.from(replaced)
    .slice(0, 120)
    .join('')
    .replace(/[. ]+$/, '');
  return reserved ? `_${safe}` : safe;
}
