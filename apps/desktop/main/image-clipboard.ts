import { MAX_CLIPBOARD_PNG_BYTES, MAX_CLIPBOARD_PNG_PIXELS } from '@conduit/workspace/protocol';

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

export function writeClipboardPng<T extends { isEmpty(): boolean }>(
  png: unknown,
  deps: {
    decode: (png: Buffer) => T;
    write: (image: T) => void;
    reportError: (error: unknown) => void;
  },
): 'copied' | 'invalid' | 'failed' {
  if (
    !(png instanceof Uint8Array) ||
    png.byteLength < 33 ||
    png.byteLength > MAX_CLIPBOARD_PNG_BYTES
  ) {
    return 'invalid';
  }
  const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (
    !bytes.subarray(0, 8).equals(PNG_SIGNATURE) ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('utf8', 12, 16) !== 'IHDR'
  ) {
    return 'invalid';
  }

  // The IHDR limit must be checked before nativeImage can allocate the decoded bitmap.
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width * height > MAX_CLIPBOARD_PNG_PIXELS) return 'invalid';

  try {
    const image = deps.decode(bytes);
    if (image.isEmpty()) return 'invalid';
    deps.write(image);
    return 'copied';
  } catch (error) {
    deps.reportError(error);
    return 'failed';
  }
}
