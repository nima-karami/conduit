import * as fs from 'node:fs';
import * as path from 'node:path';
import { snapshotAttachment } from '@conduit/workspace/conduit-mcp/attachments';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { confineToRoots, hostRealPathLeaf } from '@conduit/workspace/workbench/path-link-confine';
import { expect, it } from 'vitest';
import { LINK_KINDS, linkedProject } from '../../../test/helpers/link-kinds';
import { LibraryConfigStore } from '../library/config-store';
import { openConfined, resolveInSource } from '../library/confine';
import { ownGitDirs } from '../network/remote-operations/git-guard';
import { createDocuments } from './documents/window-documents';
import { writablePaths } from './git/bulk-paths';
import { contained, gitPlace, permitted, resolvedOnce } from './git/scope';
import {
  createPreviewTokens,
  previewRealPath,
  previewStat,
  previewVerdictForPath,
} from './preview/confine';

// Each kind of link with everything that reads a file or acts for Git, plans, previews and the Library.
// Changes to files are in files/linked-places.test.ts.
const platform = process.platform === 'win32' ? 'win32' : 'posix';
const below = (kind: (typeof LINK_KINDS)[number]) => (kind.to === 'folder' ? 'link/file' : 'link');

it.each(LINK_KINDS)('lets a person reach $name only inside', async (kind) => {
  const { at, project } = linkedProject(kind);
  const inside = kind.leads === 'inside';
  const file = at(below(kind));
  // The link as a project of its own takes nothing from the other one.
  const roots = () => [path.join(at('dir'), 'none'), project];
  const scope = { owner: false, roots, allow: () => true, emit: () => {} };
  for (const place of [undefined, resolvedOnce()]) {
    expect(contained(file, [project], place)).toBe(inside);
    expect(permitted(scope, file, undefined, 'files.read', place)).toBe(inside);
    expect(permitted(scope, at('own'), undefined, 'files.read', place)).toBe(true);
  }
});

it.each(LINK_KINDS)('changes in Git only the link itself: $name', async (kind) => {
  const { at, project } = linkedProject(kind);
  const files = kind.to === 'folder' ? ['link/file', 'link', 'own'] : ['link', 'own'];
  const expected = {
    inside: files,
    outside: ['own'],
    unknown: ['link', 'own'],
    nowhere: ['link', 'own'],
  }[kind.leads];
  expect(await writablePaths(project, files, () => true)).toEqual(expected);
  const guest = { owner: false, roots: () => [project], allow: () => true, emit: () => {} };
  // Git shows a person a link that leads nowhere, and never one that leads outside.
  expect(permitted(guest, at('link'), undefined, 'files.read', gitPlace)).toBe(
    kind.leads !== 'outside',
  );
  if (kind.to === 'file') return;
  const dirs = { top: project, gitDir: at('link'), commonDir: at('link') };
  // A folder that isn't there is no repository, and never one of this project's.
  const own = await ownGitDirs(dirs, [project]).catch(() => false);
  expect(own).toBe(kind.leads === 'inside');
});

it.each(LINK_KINDS)('hands an agent and the Library $name only inside', async (kind) => {
  const { at, project, away } = linkedProject(kind);
  const ok = kind.leads === 'inside';
  const sender = { home: project, roots: [] } as never;
  expect((await snapshotAttachment(sender, at(below(kind)))).ok).toBe(ok);
  const source = resolveInSource(project, below(kind));
  expect(source.ok).toBe(ok);
  if (source.ok) {
    const opened = openConfined(source);
    expect(opened.ok).toBe(true);
    if (opened.ok) fs.closeSync(opened.fd);
  }
  const store = new LibraryConfigStore(path.join(away, 'profile'));
  const { collections: _, ...config } = store.config;
  const added = {
    id: 's-00000001',
    name: 'S',
    path: at(below(kind)),
    kind: 'file' as const,
    exclude: [],
  };
  const saved = store.save({
    ...config,
    collections: [{ id: 'c-00000001', name: 'C', sources: [added] }],
  } as never);
  // The owner may add any file, as long as it is known which.
  expect(saved.ok).toBe(ok || kind.leads === 'outside');
});

it.each(LINK_KINDS)('previews $name only inside', async (kind) => {
  const { at, project } = linkedProject(kind);
  const tokens = createPreviewTokens(new Uint8Array(32));
  const root = await tokens.grant(project);
  if (!root) throw Error('no root');
  const file = at(below(kind));
  const verdict = await previewVerdictForPath(file, root, previewStat, previewRealPath);
  expect(verdict).toMatchObject(
    kind.leads === 'inside' ? { ok: true } : { ok: false, reason: 'blocked' },
  );
  const deps = { realPathLeaf: hostRealPathLeaf(platform), platform, caseSensitive: true } as const;
  const opened = await confineToRoots(file, [project], deps);
  // A path in a terminal may name a file that isn't there yet, and its place is known then.
  if (opened) expect(contained(opened.real, [project])).toBe(true);
  if (kind.leads === 'outside' || kind.leads === 'unknown') expect(opened).toBeNull();
});

const plan = '# Plan\n';
/** Both people open the project's plans, which lie behind the link. */
function documents(kind: (typeof LINK_KINDS)[number], who: 'owner' | 'guest') {
  const made = linkedProject(kind);
  fs.symlinkSync(made.at('link'), made.at('.conduit'), 'junction');
  const all = createDocuments();
  const said: HostToWebview[] = [];
  const window = all.open({
    who: who === 'owner' ? 'local' : ({ kind: 'user', id: 'guest' } as never),
    roots: () => [made.project],
    allow: () => true,
    emit: (message) => said.push(message),
  });
  return { ...made, all, window, said };
}
const folders = LINK_KINDS.filter((kind) => kind.to === 'folder');
it.each(
  folders.flatMap((kind) =>
    (['owner', 'guest'] as const).map((who) => ({ kind, who, name: kind.name })),
  ),
)('writes a plan of the $who behind $name only at a known place', async ({ kind, who }) => {
  const { project, window, said, outside, all, at } = documents(kind, who);
  const before = outside();
  const write = { type: 'plan:write', root: project, slug: 'one', markdown: plan, base: null };
  await window.post(write);
  // The owner's own `.conduit` may be a link that leads elsewhere.
  const ok = kind.leads === 'inside' || (kind.leads === 'outside' && who === 'owner');
  expect(said.some((message) => message.type === 'plan:error')).toBe(!ok);
  if (ok) expect(fs.readdirSync(at('link/plans'))).toContain('one.md');
  else expect(outside()).toEqual(before);
  window.close();
  all.close();
});

it('stays quiet while a link changes back and forth under the watchers', async () => {
  const [near, far, loop] = ['inside', 'outside', 'nowhere'].map((leads) => {
    const kind = folders.find((one) => one.leads === leads);
    if (!kind) throw Error(leads);
    return documents(kind, 'guest');
  });
  // An error in a timer fails this test by itself.
  for (let turn = 0; turn < 60; turn++) {
    for (const one of [near, far, loop]) {
      fs.rmSync(one.at('link'));
      fs.symlinkSync(
        [one.at('dir'), one.away, one.at('link')][turn % 3],
        one.at('link'),
        'junction',
      );
      one.all.sync();
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  for (const one of [near, far, loop]) one.all.close();
});
