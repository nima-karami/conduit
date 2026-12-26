import { expect, it } from 'vitest';
import type { WebviewToHost } from '../protocol';
import { noAnswer } from './no-answer';

const sessionId = 's',
  root = '/a',
  path = '/a/b',
  requestId = 42;
const requests: WebviewToHost[] = [
  { type: 'git:history', sessionId, requestId, repoRoot: root, query: 'needle' },
  { type: 'git:commitDiff', sessionId, requestId, sha: 'abcdef0', root },
  {
    type: 'git:rangeDiff',
    sessionId,
    requestId,
    base: { kind: 'branch', ref: 'main' },
    head: { kind: 'working' },
  },
  { type: 'git:resolveRange', sessionId, requestId, preset: 'unpushed' },
  { type: 'git:headBlob', path, requestId },
  { type: 'git:blame', sessionId, path },
  { type: 'git:refs', sessionId, requestId },
  { type: 'git:switch', sessionId, target: { kind: 'branch', ref: 'main' } },
  { type: 'searchFiles', sessionId, root, query: '' },
  { type: 'contentSearch', sessionId, root, requestId, query: { text: 'word' } },
  { type: 'indexProject', root },
  { type: 'resolveModule', sessionId, requestId, fromFile: path, specifier: './other' },
  { type: 'pathExists', path },
  { type: 'resolvePathToken', sessionId, requestId, tokens: [] },
  { type: 'validateCommits', sessionId, tokens: ['abcd123'] },
];
it.each(requests)('settles $type when the engine is away', (m) => {
  const result = noAnswer(m, 'offline');
  expect(result).not.toBeNull();
  if ('requestId' in m) expect(result).toMatchObject({ requestId });
  if ('repoRoot' in m) expect(result).toMatchObject({ repoRoot: root });
  if (m.type === 'git:history') expect(result).toMatchObject({ state: 'error', query: 'needle' });
  if (m.type === 'indexProject') expect(result).toMatchObject({ root, done: true });
  if (m.type === 'git:switch') expect(result).toMatchObject({ ok: false, message: 'offline' });
});

it('explains why a search could not run without treating the response as a match count', () => {
  const query = { text: 'needle' };
  const result = noAnswer({ type: 'contentSearch', sessionId, root, requestId, query }, 'offline');
  expect(result).toMatchObject({ requestId, root, error: "Couldn't search. offline" });
});

it('marks the failed source index response so the editor can retain its existing index', () => {
  const result = noAnswer({ type: 'indexProject', root }, 'offline');
  expect(result).toMatchObject({ root, error: 'offline' });
});

it('answers a folder with why it could not be read, never as an empty one', () => {
  expect(noAnswer({ type: 'readDir', path }, 'offline')).toEqual({
    type: 'dirEntries',
    path,
    entries: [],
    error: 'offline',
  });
});
