import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { FILE_UPLOAD_LIMIT, type UploadPart } from '@conduit/workspace/contracts/upload';
import { createUnfinishedMoves } from '@conduit/workspace/workbench/unfinished-moves';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { createUploads } from './uploads';

const reserve = 1024n * 1024n * 1024n;
function setup(bytes = reserve * 10n) {
  const folder = testTempDir('upload-target-');
  const moves = createUnfinishedMoves(testTempDir('upload-journal-'));
  const free = vi.fn(async () => bytes);
  const uploads = createUploads(() => [folder], vi.fn(), moves, { count: 8, bytes: 8 }, free);
  const base = { folder, id: 'first', name: 'thing', onConflict: 'refuse' } as const;
  const send = (part: UploadPart) => uploads.part(part, undefined, true);
  return { folder, moves, free, uploads, base, send };
}

it('lets one large folder go alone, then releases the reservation for another upload', async () => {
  const { folder, uploads, base, send } = setup();
  const other = { ...base, id: 'other', name: 'other.txt' };
  try {
    expect(await send({ ...base, entry: 'begin', directory: true, bytes: 9 })).toMatchObject({
      ok: true,
    });
    expect(await send({ ...other, entry: 'begin', directory: false, bytes: 1 })).toMatchObject({
      ok: false,
      code: 'busy',
    });
    expect(await send({ ...base, entry: 'directory', relative: ['nested'] })).toMatchObject({
      ok: true,
    });
    expect(
      await send({
        ...base,
        entry: 'append',
        relative: ['nested', 'a.txt'],
        base64: Buffer.from('123456789').toString('base64'),
        last: true,
      }),
    ).toMatchObject({ ok: true });
    expect(existsSync(path.join(folder, 'thing'))).toBe(false);
    expect(await send({ ...base, entry: 'commit' })).toMatchObject({ ok: true });
    expect(readFileSync(path.join(folder, 'thing', 'nested', 'a.txt'), 'utf8')).toBe('123456789');
    expect(await send({ ...other, entry: 'begin', directory: false, bytes: 1 })).toMatchObject({
      ok: true,
    });
    expect(await send({ ...other, entry: 'cancel' })).toMatchObject({ ok: true });
    expect(readdirSync(folder)).toEqual(['thing']);
  } finally {
    await uploads.close();
  }
});

it('reserves disk space before starting, and clears staging if free space runs out during the copy', async () => {
  const { folder, free, uploads, base, send } = setup(reserve + 1n);
  try {
    expect(
      await send({ ...base, entry: 'begin', directory: false, bytes: FILE_UPLOAD_LIMIT + 1 }),
    ).toMatchObject({ ok: false, error: expect.stringContaining('2 GiB') });
    expect(await send({ ...base, entry: 'begin', directory: false, bytes: 2 })).toMatchObject({
      ok: false,
      error: expect.stringContaining('1 GiB free'),
    });
    expect(readdirSync(folder)).toEqual([]);
    expect(await send({ ...base, entry: 'begin', directory: false, bytes: 1 })).toMatchObject({
      ok: true,
    });
    free.mockResolvedValueOnce(reserve);
    expect(
      await send({ ...base, entry: 'append', relative: [], base64: 'eA==', last: true }),
    ).toMatchObject({ ok: false, error: expect.stringContaining('1 GiB free') });
    expect(readdirSync(folder)).toEqual([]);
  } finally {
    await uploads.close();
  }
});

it('discards an abandoned staged folder when a fresh engine reads the move journal', async () => {
  const { folder, moves, uploads, base, send } = setup();
  expect(await send({ ...base, entry: 'begin', directory: true, bytes: 0 })).toMatchObject({
    ok: true,
  });
  expect(readdirSync(folder)).toHaveLength(1);
  // The first upload did not get to run its close handler.
  expect(await moves.recover()).toEqual({ restored: 1, left: 0 });
  expect(readdirSync(folder)).toEqual([]);
  await uploads.close();
});
