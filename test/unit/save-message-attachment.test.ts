import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { saveMessageAttachment } from '../../electron/save-message-attachment';

vi.mock('node:fs/promises', async (load) => {
  const original = await load<typeof import('node:fs/promises')>();
  return { ...original, writeFile: vi.fn(original.writeFile) };
});

it('reports a failed zone stream, preserves the previous destination, and removes staging', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guest-attachment-save-'));
  try {
    const file = join(dir, 'guest.png');
    writeFileSync(file, 'original content');
    const write = vi.mocked(writeFile);
    const original = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    write.mockImplementationOnce(original.writeFile);
    write.mockRejectedValueOnce(new Error('unsupported alternate stream'));
    await expect(
      saveMessageAttachment(file, Buffer.from([1]), true, 'win32'),
    ).rejects.toMatchObject({
      name: 'AttachmentMarkError',
    });
    expect(readFileSync(file, 'utf8')).toBe('original content');
    expect(readdirSync(dir)).toEqual(['guest.png']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('marks Windows guest files as Internet-zone downloads and preserves the selected bytes', async () => {
  if (process.platform !== 'win32') {
    const dir = mkdtempSync(join(tmpdir(), 'guest-attachment-save-'));
    try {
      const file = join(dir, 'guest.png');
      const bytes = Buffer.from([0, 255, 7]);
      await saveMessageAttachment(file, bytes, true);
      expect(readFileSync(file)).toEqual(bytes);
      expect(() => readFileSync(`${file}:Zone.Identifier`)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'guest-attachment-save-'));
  try {
    const guest = join(dir, 'guest.png');
    const ordinary = join(dir, 'local.png');
    const bytes = Buffer.from([0, 255, 7]);
    await saveMessageAttachment(guest, bytes, true);
    await saveMessageAttachment(ordinary, bytes, false);
    expect(readFileSync(guest)).toEqual(bytes);
    expect(readFileSync(`${guest}:Zone.Identifier`, 'utf8')).toBe('[ZoneTransfer]\r\nZoneId=3\r\n');
    expect(() => readFileSync(`${ordinary}:Zone.Identifier`)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
