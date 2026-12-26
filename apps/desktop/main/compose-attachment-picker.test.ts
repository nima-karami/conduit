import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ATTACHMENT_NAME_MAX,
  decodePickedAttachments,
} from '../../../packages/workspace/conduit-mcp/attachments';
import { createComposeAttachmentPicker } from './compose-attachment-picker';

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
    expect(picker.reserve([selected])).toBeNull();

    const picked = await picker.pick([], async () => [selected]);
    if (!picked.ok) throw new Error(picked.message);
    const token = picked.files[0].token;
    expect(picked.files[0].name).toBe('report.bin');
    writeFileSync(selected, 'changed after selection');
    expect(createComposeAttachmentPicker().reserve([token])).toBeNull();
    expect(picker.reserve([token, token])).toBeNull();
    expect(picker.reserve([token, 'forged'])).toBeNull();
    const failed = picker.reserve([token]);
    expect(failed?.files).toEqual([{ name: 'report.bin', base64: 'AP8=' }]);
    expect(picker.reserve([token])).toBeNull();
    failed?.finish({
      ok: true,
      value: {
        message_id: 'm1',
        thread_id: 't1',
        recipients: [{ handle: 'guest', status: 'refused' }],
      },
    });
    const delivered = picker.reserve([token]);
    expect(delivered?.files).toEqual([{ name: 'report.bin', base64: 'AP8=' }]);
    delivered?.finish({
      ok: true,
      value: {
        message_id: 'm2',
        thread_id: 't1',
        recipients: [
          { handle: 'guest', status: 'queued' },
          { handle: 'other', status: 'refused' },
        ],
      },
    });
    expect(picker.reserve([token])).toBeNull();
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
    expect(picker.reserve([picked.files[0].token])).toBeNull();
    now += 5 * 60_000;
    expect(picker.reserve([replacement.files[0].token])).toBeNull();
  });

  it('uses a smaller total limit for remote targets and propagates unexpected picker errors', async () => {
    const picker = createComposeAttachmentPicker();
    const first = join(dir, 'first.bin');
    const second = join(dir, 'second.bin');
    writeFileSync(first, Buffer.alloc(6 * 1024 * 1024));
    writeFileSync(second, Buffer.alloc(6 * 1024 * 1024));
    expect(await picker.pick([], async () => [first, second], true)).toMatchObject({
      ok: false,
      message: expect.stringContaining('10 MiB'),
    });
    const unexpected = new Error('unexpected native picker failure');
    await expect(
      picker.pick([], async () => {
        throw unexpected;
      }),
    ).rejects.toBe(unexpected);
    expect(await picker.pick([], async () => [first, second])).toMatchObject({ ok: true });
  });

  it('rejects a name the guest attachment wire would refuse', async () => {
    const selected = join(dir, 'a'.repeat(ATTACHMENT_NAME_MAX + 1));
    writeFileSync(selected, 'test');
    expect(await createComposeAttachmentPicker().pick([], async () => [selected])).toMatchObject({
      ok: false,
    });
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

it('grants renderer file bytes only to this picker for one send attempt', async () => {
  const picker = createComposeAttachmentPicker();
  const native = async () => {
    throw Error('Native dialog should stay closed');
  };
  const result = await picker.pick([], native, false, [
    { name: 'note.txt', data: Uint8Array.of(1, 2, 3) },
  ]);
  expect(result.ok).toBe(true);
  if (!result.ok) throw Error(result.message);
  const [file] = result.files;
  expect(createComposeAttachmentPicker().reserve([file.token])).toBeNull();
  const snapshot = picker.reserve([file.token]);
  expect(snapshot?.files).toEqual([{ name: 'note.txt', base64: 'AQID' }]);
  snapshot?.finish();
  expect(picker.reserve([file.token])).toBeNull();
  expect(
    await picker.pick([], native, false, [{ name: '../note', data: Uint8Array.of(1) }]),
  ).toMatchObject({ ok: false });
  const sixMiB = new Uint8Array(6 * 1024 * 1024);
  const files = ['one', 'two', 'three', 'four', 'five'].map((name) => ({ name, data: sixMiB }));
  expect(await picker.pick([], native, false, files)).toMatchObject({
    ok: false,
    message: expect.stringContaining('25 MiB'),
  });
});
