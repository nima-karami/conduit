import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { saveMessageAttachment } from '../../electron/save-message-attachment';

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
