import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createComposeAttachmentPicker } from '../../electron/compose-attachment-picker';
import { decodePickedAttachments } from '../../src/conduit-mcp/attachments';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'conduit-compose-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('native compose attachment grants', () => {
  it('requires a token from this picker and transfers the selected bytes at most once', async () => {
    const picker = createComposeAttachmentPicker();
    const selected = join(dir, 'report.bin');
    writeFileSync(selected, Buffer.from([0, 255]));
    expect(picker.take([selected])).toBeNull();

    const picked = await picker.pick([], async () => [selected]);
    if (!picked.ok) throw new Error(picked.message);
    const token = picked.files[0].token;
    expect(picked.files[0].name).toBe('report.bin');
    writeFileSync(selected, 'changed after selection');
    expect(createComposeAttachmentPicker().take([token])).toBeNull();
    expect(picker.take([token, token])).toBeNull();
    expect(picker.take([token, 'forged'])).toBeNull();
    expect(picker.take([token])).toEqual([{ name: 'report.bin', base64: 'AP8=' }]);
    expect(picker.take([token])).toBeNull();
  });

  it('rejects expired grants and grants removed from the draft', async () => {
    let now = 0;
    const picker = createComposeAttachmentPicker(() => now);
    const selected = join(dir, 'report.bin');
    writeFileSync(selected, 'test');
    const picked = await picker.pick([], async () => [selected]);
    if (!picked.ok) throw new Error(picked.message);
    const replacement = await picker.pick([], async () => [selected]);
    if (!replacement.ok) throw new Error(replacement.message);
    expect(picker.take([picked.files[0].token])).toBeNull();
    now += 5 * 60_000;
    expect(picker.take([replacement.files[0].token])).toBeNull();
  });

  it('accepts canonical payload bytes and refuses paths or malformed bytes on C2', () => {
    expect(decodePickedAttachments([{ name: 'report.bin', base64: 'AP8=' }])?.[0]?.data).toEqual(
      Buffer.from([0, 255]),
    );
    expect(decodePickedAttachments([{ path: '/tmp/report.bin' }])).toBeNull();
    expect(decodePickedAttachments([{ name: '../report.bin', base64: 'AP8=' }])).toBeNull();
    expect(decodePickedAttachments([{ name: 'report.bin', base64: 'AP8' }])).toBeNull();
  });
});
