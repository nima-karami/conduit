import * as fs from 'node:fs';
import * as path from 'node:path';
import type { UploadPart } from '@conduit/workspace/contracts/upload';
import { readDir } from '@conduit/workspace/file-service';
import { inTurn } from '@conduit/workspace/workbench/place-new';
import { expect, it, vi } from 'vitest';
import { treeOf } from '../../../../test/helpers/link-kinds';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { createUploads } from './uploads';

// A folder of the project changes while an upload waits. The project is opened through a link.
const lead = (to: string, at: string) =>
  fs.symlinkSync(to, at, process.platform === 'win32' ? 'junction' : null);
function setup() {
  const [project, away, side] = ['up-project-', 'up-away-', 'up-side-'].map((name) =>
    fs.realpathSync.native(testTempDir(name)),
  );
  fs.mkdirSync(path.join(project, 'into'));
  fs.mkdirSync(path.join(project, 'other'));
  fs.writeFileSync(path.join(away, 'theirs'), 'theirs');
  const folder = path.join(project, 'into');
  const opened = path.join(side, 'opened');
  lead(folder, opened);
  const when = { recorded: (_: number) => {}, room: () => {}, trashed: () => {} };
  let records = 0;
  const moves = {
    begin: () => ({ set: async () => when.recorded(++records), clear: async () => {} }),
  };
  const trash = vi.fn(async (file: string) => {
    fs.rmSync(file);
    when.trashed();
  });
  const free = async () => {
    when.room();
    return 2n ** 40n;
  };
  const uploads = createUploads(() => [project, opened], trash, moves, undefined, free);
  const base = { folder: opened, id: 'one', name: 'thing', onConflict: 'overwrite' } as const;
  return {
    project,
    away,
    folder,
    when,
    trash,
    send: (part: object) => uploads.part({ ...base, ...part } as UploadPart, undefined, true),
    /** The folder itself moves aside and its name leads outside. */
    swap() {
      fs.renameSync(folder, `${folder}-before`);
      lead(away, folder);
    },
    /** The name the project was opened by leads to another of its folders. */
    lead() {
      fs.rmSync(opened);
      lead(path.join(project, 'other'), opened);
    },
    /** The hidden item that waits is replaced by a link. */
    replaceWaiting() {
      const [waiting] = fs.readdirSync(folder).filter((name) => name.startsWith('.conduit-'));
      fs.rmSync(path.join(folder, waiting), { recursive: true });
      lead(away, path.join(folder, waiting));
    },
  };
}
const directory = { entry: 'begin', directory: true, bytes: 1 };
const file = { entry: 'begin', directory: false, bytes: 1 };
const text = { entry: 'append', relative: [], base64: 'eA==', last: true };
const changed = 'The target folder changed.';
const waitingChanged = 'The temporary folder changed.';

it('begins nothing once its folder is another one', async () => {
  const { project, when, lead: leadAway, send } = setup();
  when.recorded = leadAway;
  expect(await send(directory)).toMatchObject({ ok: false, error: changed });
  expect(treeOf(project)).toEqual(['/into', '/other']);
});

it('adds nothing to what waits when that became a link', async () => {
  const { away, replaceWaiting, send } = setup();
  expect(await send(directory)).toMatchObject({ ok: true });
  replaceWaiting();
  const inside = { ...text, relative: ['new'] };
  expect(await send(inside)).toMatchObject({ ok: false, error: waitingChanged });
  expect(treeOf(away)).toEqual(['/theirs=theirs']);
});

it('makes no folder in what waits when that became a link', async () => {
  const { away, replaceWaiting, send } = setup();
  expect(await send(directory)).toMatchObject({ ok: true });
  replaceWaiting();
  const folder = { entry: 'directory', relative: ['new'] };
  expect(await send(folder)).toMatchObject({ ok: false, error: waitingChanged });
  expect(treeOf(away)).toEqual(['/theirs=theirs']);
});

/** A whole file that only has to get its name, over one that is there. */
async function ready() {
  const upload = setup();
  fs.writeFileSync(path.join(upload.folder, 'thing'), 'old');
  expect(await upload.send(file)).toMatchObject({ ok: true });
  expect(await upload.send(text)).toMatchObject({ ok: true });
  return upload;
}

it('replaces nothing when its folder became another one while it waited for its turn', async () => {
  const { folder, project, trash, lead: leadAway, send } = await ready();
  let started = () => {};
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  let done = () => {};
  const before = inTurn(folder, () => {
    started();
    return new Promise<void>((resolve) => {
      done = resolve;
    });
  });
  await waiting;
  const placing = send({ entry: 'commit' });
  // It has looked at its folder and waits now.
  await new Promise((resolve) => setTimeout(resolve, 50));
  leadAway();
  done();
  await before;
  expect(await placing).toMatchObject({ ok: false, error: changed });
  expect(trash).not.toHaveBeenCalled();
  expect(fs.readFileSync(path.join(project, 'into', 'thing'), 'utf8')).toBe('old');
});

it('gives no name once its folder is another one', async () => {
  const { folder, when, lead: leadAway, send } = await ready();
  when.trashed = leadAway;
  expect(await send({ entry: 'commit' })).toMatchObject({
    ok: false,
    error: expect.stringContaining(changed),
  });
  expect(fs.existsSync(path.join(folder, 'thing'))).toBe(false);
});

it('gives no name in a folder that became a link right before', async () => {
  const { away, folder, when, swap, send } = await ready();
  const [waiting] = fs.readdirSync(folder).filter((name) => name.startsWith('.conduit-'));
  fs.writeFileSync(path.join(away, waiting), 'planted');
  when.recorded = swap;
  expect(await send({ entry: 'commit' })).toMatchObject({
    ok: false,
    error: expect.stringContaining('A folder was changed meanwhile'),
  });
  expect(fs.existsSync(path.join(away, 'thing'))).toBe(false);
});

// Windows does not take the right to delete from a folder this way.
it.skipIf(process.platform === 'win32')('lists an upload only once it is left over', async () => {
  const { folder, send } = setup();
  expect(await send(file)).toMatchObject({ ok: true });
  const [waiting] = fs.readdirSync(folder);
  expect(waiting).toMatch(/^\.conduit-moving-/);
  expect(await readDir(folder)).toEqual([]);
  fs.chmodSync(folder, 0o500);
  try {
    expect(await send({ entry: 'cancel' })).toMatchObject({ ok: false });
  } finally {
    fs.chmodSync(folder, 0o700);
  }
  expect(await readDir(folder)).toMatchObject([{ name: waiting }]);
});
