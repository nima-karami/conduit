import { basename } from 'node:path';
import { expect, it } from 'vitest';
import { publishPreview } from './publish-preview.mjs';

const windows = ['p/latest.yml', 'p/Conduit-Setup-1.exe', 'p/Conduit-Setup-1.exe.blockmap'];
const preview = { version: '0.86.0-preview.1', commit: 'c1', files: windows, notes: 'p/notes.md' };

/** GitHub with at most one release. `broken` fails that command as a lost connection does. */
function github(existing?: { commit: string; assets?: string[]; stable?: boolean }, broken = '') {
  const calls: string[] = [];
  let release = existing;
  const gh = (args: string[]) => {
    const verb = args[1];
    calls.push([verb, ...args.filter((a) => a.startsWith('p/')).map((a) => basename(a))].join(' '));
    if (verb === broken) throw Error('no connection');
    if (verb === 'create') {
      if (release) throw Error('already exists');
      expect(args).toEqual(expect.arrayContaining(['--prerelease', '--latest=false']));
      release = { commit: args[args.indexOf('--target') + 1] };
    }
    if (!release) throw Error('release not found');
    return JSON.stringify({
      isPrerelease: !release.stable,
      targetCommitish: release.commit,
      assets: (release.assets ?? []).map((name) => ({ name })),
    });
  };
  return { gh, calls };
}

it('puts the update file up last', () => {
  const { gh, calls } = github();
  publishPreview(preview, gh);
  expect(calls).toEqual([
    'create notes.md',
    'view',
    'upload Conduit-Setup-1.exe Conduit-Setup-1.exe.blockmap',
    'upload latest.yml',
  ]);
});

it('adds to the release that the other system made, and finishes one that stopped half way', () => {
  const { gh, calls } = github({
    commit: 'c1',
    assets: ['latest-linux.yml', 'Conduit-Setup-1.exe'],
  });
  publishPreview(preview, gh);
  expect(calls.at(-1)).toBe('upload latest.yml');
});

it.each([
  ['a release of another commit', github({ commit: 'c2' }), 'belongs to something else'],
  ['a Stable', github({ commit: 'c1', stable: true }), 'belongs to something else'],
  ['files that apps may have', github({ commit: 'c1', assets: ['latest.yml'] }), 'already has'],
  ['no connection', github(undefined, 'create'), 'no connection'],
])('uploads nothing for %s', (_name, { gh, calls }, message) => {
  expect(() => publishPreview(preview, gh)).toThrow(message);
  expect(calls.some((call) => call.startsWith('upload'))).toBe(false);
});

it('stops before the update file when the app does not go up', () => {
  const { gh, calls } = github(undefined, 'upload');
  expect(() => publishPreview(preview, gh)).toThrow('no connection');
  expect(calls).not.toContain('upload latest.yml');
});

it.each([
  ['a Stable version', { version: '0.86.0' }],
  ['no update file', { files: windows.slice(1) }],
  ['two of them', { files: [...windows, 'p/latest-linux.yml'] }],
  ['no app', { files: windows.slice(0, 1) }],
])('asks GitHub nothing for %s', (_name, wrong) => {
  const { gh, calls } = github();
  expect(() => publishPreview({ ...preview, ...wrong }, gh)).toThrow();
  expect(calls).toEqual([]);
});
