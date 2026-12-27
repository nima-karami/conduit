import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { HostToWebview } from '@conduit/workspace/protocol';
import type { Session } from '@conduit/workspace/types';
import { afterEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { createChanges } from './changes';
import { createWindowProject } from './window-project';

type Open = () => Promise<unknown>;
const during = vi.hoisted(() => ({
  open: (_file: string, open: Open): Promise<unknown> => open(),
}));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const open = (...args: Parameters<typeof real.open>) =>
    during.open(`${args[0]}`, () => real.open(...args));
  return { ...real, open, default: { ...real, open } };
});
afterEach(() => {
  during.open = (_, open) => open();
});

// Windows without developer mode makes no links to files.
const onUnix = it.skipIf(process.platform === 'win32');
const onMac = it.skipIf(process.platform !== 'darwin');
const THEIRS = 'the text of a file elsewhere';
const NAMES = ['notes.txt', 'picture.png'];

/** Someone else at a project whose two files are committed and changed since. */
function guest() {
  const [root, away] = ['diff-project-', 'diff-away-'].map((name) =>
    fs.realpathSync.native(testTempDir(name)),
  );
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.invalid', ...args], {
      cwd: root,
      encoding: 'utf8',
    });
  const at = (name: string) => path.join(root, name);
  fs.writeFileSync(path.join(away, 'theirs'), THEIRS);
  git('init', '-q');
  for (const name of NAMES) fs.writeFileSync(at(name), 'before');
  git('add', '.');
  git('commit', '-qm', 'one');
  for (const name of NAMES) fs.writeFileSync(at(name), 'after!');
  const session = { id: 's', name: 's', home: root, roots: [], agentId: 'a', status: 'running' };
  const messages: HostToWebview[] = [];
  let onRead = (_file: string) => {};
  const project = createWindowProject({
    changes: createChanges(),
    who: { person: 'guest', device: 'second', via: 'client' },
    sessions: () => [{ ...session, createdAt: 0, lastActiveAt: 0 } as Session],
    roots: () => [root],
    allow: (_, file) => {
      onRead(file);
      return true;
    },
    emit: (message) => messages.push(message),
    userData: testTempDir('diff-profile-'),
    suspect: vi.fn(),
    warn: vi.fn(),
    linkLog: { debug: vi.fn(), warn: vi.fn() },
    setRepos: () => true,
    pinRepo: vi.fn(),
    unpinRepo: vi.fn(),
    setAutoRepo: vi.fn(),
    mergeRepoGit: vi.fn(),
  });
  const sha = git('rev-parse', 'HEAD').trim();
  const asks = {
    async range() {
      await project.post({
        type: 'git:rangeDiff',
        sessionId: 's',
        base: { kind: 'commit', sha },
        head: { kind: 'working' },
        requestId: 1,
      });
    },
    async file() {
      for (const name of NAMES) await project.post({ type: 'readDiff', path: at(name) });
    },
    async blame() {
      for (const name of NAMES)
        await project.post({ type: 'git:blame', sessionId: 's', path: at(name) });
    },
    async committed() {
      for (const name of NAMES)
        await project.post({ type: 'git:headBlob', path: at(name), requestId: 1 });
      await project.post({ type: 'git:commitDiff', sessionId: 's', sha, requestId: 2 });
      await project.post({ type: 'git:history', sessionId: 's', query: 'elsewhere' });
    },
    async search() {
      await project.post({
        type: 'contentSearch',
        sessionId: 's',
        root,
        query: { text: 'e', matchCase: false, wholeWord: false, regex: false },
        requestId: 1,
      });
      await vi.waitFor(() =>
        expect(messages.some((m) => m.type === 'contentSearchResults')).toBe(true),
      );
    },
  };
  return {
    at,
    leadAway(name: string) {
      fs.rmSync(at(name));
      fs.symlinkSync(path.join(away, 'theirs'), at(name));
    },
    whenRead: (then: (file: string) => void) => {
      onRead = then;
    },
    async ask(how: keyof typeof asks) {
      messages.length = 0;
      await asks[how]();
      project.close();
      return JSON.stringify(messages);
    },
  };
}
const holds = (sent: string, text: string) =>
  sent.includes(text) || sent.includes(Buffer.from(text).toString('base64'));
const diffs = ['range', 'file'] as const;
const ways = [...diffs, 'blame', 'committed', 'search'] as const;

it.each(diffs)('shows a guest their own changed files in a %s diff', async (how) => {
  const sent = await guest().ask(how);
  expect(sent).toContain('"work":"after!"');
  expect(sent).toContain(Buffer.from('after!').toString('base64'));
});

it.each([
  ['blame', 'git:blameResult', '"uncommitted":true'],
  ['committed', 'git:commitDiffResult', '"work":"before"'],
  ['search', 'contentSearchResults', 'after!'],
] as const)('answers a guest about their own files: %s', async (how, type, text) => {
  const sent = await guest().ask(how);
  expect(sent).toContain(type);
  expect(sent).toContain(text);
});

onUnix.each(ways)('takes nothing from where a link leads: %s', async (how) => {
  const { at, leadAway, ask } = guest();
  for (const name of NAMES) leadAway(name);
  expect(fs.readFileSync(at('notes.txt'), 'utf8')).toBe(THEIRS);
  expect(holds(await ask(how), THEIRS)).toBe(false);
});

onMac.each(ways)('takes nothing from where a link without permissions leads: %s', async (how) => {
  const { at, leadAway, ask } = guest();
  for (const name of NAMES) {
    leadAway(name);
    execFileSync('/bin/chmod', ['-h', '000', at(name)]);
  }
  expect(fs.readFileSync(at('notes.txt'), 'utf8')).toBe(THEIRS);
  expect(holds(await ask(how), THEIRS)).toBe(false);
});

onUnix.each(NAMES.flatMap((name) => diffs.map((how) => [name, how] as const)))(
  'opens %s only where it was checked, for a %s diff',
  async (name, how) => {
    const { at, leadAway, ask } = guest();
    let opened = 0;
    // Only the open itself meets the link.
    during.open = async (file, open) => {
      if (file !== at(name)) return open();
      opened++;
      const own = fs.readFileSync(file);
      leadAway(name);
      try {
        return await open();
      } finally {
        fs.rmSync(file);
        fs.writeFileSync(file, own);
      }
    };
    const sent = await ask(how);
    expect(opened).toBeGreaterThan(0);
    expect(holds(sent, THEIRS)).toBe(false);
  },
);

onUnix('shows no diff of a file whose name leads elsewhere by now', async () => {
  const { at, leadAway, whenRead, ask } = guest();
  let asked = 0;
  // The last question before it is sent, after all was read.
  whenRead((file) => {
    if (file === at('notes.txt') && ++asked === 7) leadAway('notes.txt');
  });
  expect(await ask('file')).not.toContain('"work":"after!"');
  expect(asked).toBe(7);
});
