import { describe, expect, it, vi } from 'vitest';
import { writeClipboardPng } from '../../electron/image-clipboard';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function deps() {
  const image = { isEmpty: vi.fn(() => false) };
  return { decode: vi.fn((_png: Buffer) => image), write: vi.fn(), reportError: vi.fn(), image };
}

describe('writeClipboardPng', () => {
  it('decodes a bounded PNG and writes its bitmap', () => {
    const d = deps();
    expect(writeClipboardPng(new Uint8Array(PNG), d)).toBe('copied');
    expect(d.decode).toHaveBeenCalledWith(PNG);
    expect(d.write).toHaveBeenCalledWith(d.image);
  });

  it('refuses bad signatures and non-byte payloads before decoding', () => {
    const d = deps();
    const wrongSignature = Buffer.from(PNG);
    wrongSignature[0] = 0;
    expect(writeClipboardPng(wrongSignature, d)).toBe('invalid');
    expect(writeClipboardPng(Uint8Array.of(1, 2, 3), d)).toBe('invalid');
    expect(writeClipboardPng(Array.from(PNG), d)).toBe('invalid');
    expect(d.decode).not.toHaveBeenCalled();
    expect(d.write).not.toHaveBeenCalled();
  });

  it('refuses an oversized byte payload before decoding', () => {
    const oversized = new Uint8Array(64 * 1024 * 1024 + 1);
    oversized.set(PNG);
    const d = deps();
    expect(writeClipboardPng(oversized, d)).toBe('invalid');
    expect(d.decode).not.toHaveBeenCalled();
  });

  it('refuses an oversized pixel count before decoding', () => {
    const oversized = Buffer.from(PNG);
    oversized.writeUInt32BE(8192, 16);
    oversized.writeUInt32BE(8192, 20);
    const d = deps();
    expect(writeClipboardPng(oversized, d)).toBe('invalid');
    expect(d.decode).not.toHaveBeenCalled();
  });

  it('refuses empty decodes and reports clipboard failures', () => {
    const d = deps();
    d.image.isEmpty.mockReturnValueOnce(true);
    expect(writeClipboardPng(PNG, d)).toBe('invalid');
    expect(d.write).not.toHaveBeenCalled();
    const error = new Error('clipboard unavailable');
    d.write.mockImplementationOnce(() => {
      throw error;
    });
    expect(writeClipboardPng(PNG, d)).toBe('failed');
    expect(d.reportError).toHaveBeenCalledWith(error);
  });
});
