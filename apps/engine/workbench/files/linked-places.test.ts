import * as fs from 'node:fs';
import * as path from 'node:path';
import { writeFile } from '@conduit/workspace/file-service';
import { nodeOutgoingPathDeps, validateOutgoingPaths } from '@conduit/workspace/outgoing-paths';
import { fsCopy, fsMove } from '@conduit/workspace/workbench/fs-dnd';
import { fsImport } from '@conduit/workspace/workbench/fs-import';
import {
  createDir,
  createFile,
  remove,
  removePermanent,
  rename,
} from '@conduit/workspace/workbench/fs-mutations';
import { expect, it, vi } from 'vitest';
import { LINK_KINDS, type LinkKind, linkedProject } from '../../../../test/helpers/link-kinds';
import { remoteReach } from '../reach';
import { createUploads } from './uploads';

// Each kind of link with each thing that is done to a file.
type Project = ReturnType<typeof linkedProject>;
type Result = { ok: boolean; error?: string };
type Work = (p: Project, target: string) => Promise<Result>;

const io = { trash: async (file: string) => fs.rmSync(file, { recursive: true }) };
const remotely = (expected: string | null) => ({ expected, stillAllowed: async () => true });
const uploading = (p: Project) =>
  createUploads(() => [p.project], io.trash, { begin: () => undefined } as never);

/** Works on what the path leads to: allowed only inside. */
const through: Record<string, Work> = {
  save: (p, to) => writeFile(to, 'new', [p.project]),
  'save a file that was opened': (p, to) =>
    writeFile(to, 'new', [], { add: async () => {}, has: async () => false, size: 0 }).then(
      (saved) => (saved.ok ? saved : writeFile(to, 'new', [p.project])),
    ),
};
/** Makes something in the folder the path leads to: allowed only inside. */
const into: Record<string, Work> = {
  'save a new file': (p, to) => writeFile(path.join(to, 'made'), 'new', [p.project]),
  'save a new file from another device': (p, to) =>
    writeFile(path.join(to, 'made'), 'new', [p.project], undefined, undefined, remotely(null)),
  'make a file': (p, to) => createFile(path.join(to, 'made'), [p.project]),
  'make a file two folders down': (p, to) => createFile(path.join(to, 'a/made'), [p.project]),
  'make a folder': (p, to) => createDir(path.join(to, 'made'), [p.project]),
  'rename into it': (p, to) => rename(p.at('own'), path.join(to, 'made'), [p.project]),
  'move into it': (p, to) => fsMove(p.at('own'), path.join(to, 'made'), [p.project], io),
  'copy into it': (p, to) => fsCopy(p.at('own'), path.join(to, 'made'), [p.project], io),
  'import into it': (p, to) => fsImport([p.at('own')], to, () => [p.project], io),
  'upload into it': (p, folder) =>
    uploading(p).part({
      id: 'one',
      folder,
      name: 'made',
      base64: 'bmV3',
      last: true,
      onConflict: 'refuse',
    }),
};
/** Takes an entry in the folder the path leads to: allowed only inside. */
const outOf: Record<string, Work> = {
  'rename from it': (p, to) => rename(path.join(to, 'file'), p.at('made'), [p.project]),
  'move from it': (p, to) => fsMove(path.join(to, 'file'), p.at('made'), [p.project], io),
  'copy from it': (p, to) => fsCopy(path.join(to, 'file'), p.at('made'), [p.project], io),
  'delete in it': (p, to) => remove(path.join(to, 'file'), [p.project], io.trash),
  'delete in it for good': (p, to) => removePermanent(path.join(to, 'file'), [p.project]),
  'replace in it': (p, to) =>
    fsMove(p.at('own'), path.join(to, 'file'), [p.project], io, { onConflict: 'replace' }),
};
/** About the link itself: allowed wherever it leads. */
const itself: Record<string, Work> = {
  rename: (p, link) => rename(link, p.at('made'), [p.project]),
  move: (p, link) => fsMove(link, p.at('dir/made'), [p.project], io),
  delete: (p, link) => remove(link, [p.project], io.trash),
  'delete for good': (p, link) => removePermanent(link, [p.project]),
};

const cells = (kinds: LinkKind[], works: Record<string, Work>) =>
  kinds.flatMap((kind) => Object.entries(works).map(([name, work]) => ({ name, kind, work })));
const folders = LINK_KINDS.filter((kind) => kind.to === 'folder');

async function check(kind: LinkKind, work: Work, below: string, ok: boolean) {
  const project = linkedProject(kind);
  const before = project.outside();
  const answer = await work(project, project.at('link', below));
  expect(answer).toMatchObject(ok ? { ok } : { ok, error: expect.any(String) });
  if (ok) return project;
  expect(project.outside()).toEqual(before);
  expect(fs.readFileSync(project.at('own'), 'utf8')).toBe('own');
  expect(fs.readdirSync(project.project).filter((n) => n.startsWith('.'))).toEqual([]);
  return project;
}

it.each(cells(LINK_KINDS, through))('$name through $kind.name', async ({ kind, work }) => {
  const ok = kind.leads === 'inside';
  const { at } = await check(kind, work, kind.to === 'folder' ? 'file' : '', ok);
  if (ok) expect(fs.readFileSync(at('dir/file'), 'utf8')).toBe('new');
  expect(fs.lstatSync(at('link')).isSymbolicLink()).toBe(true);
});

it.each(cells(folders, into))('$name: $kind.name', async ({ kind, work }) => {
  const { at } = await check(kind, work, '', kind.leads === 'inside');
  if (kind.leads === 'inside') expect(fs.readdirSync(at('dir')).length).toBeGreaterThan(1);
});

it.each(cells(folders, outOf))('$name: $kind.name', async ({ kind, work }) => {
  await check(kind, work, '', kind.leads === 'inside');
});

it.each(cells(LINK_KINDS, itself))('$name $kind.name', async ({ kind, work }) => {
  const project = linkedProject(kind);
  const before = kind.leads === 'unknown' ? [] : project.outside();
  const answer = await work(project, project.at('link'));
  expect(answer).toMatchObject({ ok: true });
  expect(fs.lstatSync(project.at('link'), { throwIfNoEntry: false })).toBeUndefined();
  if (kind.leads !== 'unknown') expect(project.outside()).toEqual(before);
  expect(fs.readFileSync(project.at('dir/file'), 'utf8')).toBe('own');
});

it.each(LINK_KINDS)('hands out $name only when it leads inside', async (kind) => {
  const { at, project } = linkedProject(kind);
  const folder = { present: [project], missing: [] };
  const target = at('link', kind.to === 'folder' ? 'file' : '');
  const verdict = validateOutgoingPaths([target], folder, nodeOutgoingPathDeps(process.platform));
  expect(verdict.ok).toBe(kind.leads === 'inside');
});

it.each(LINK_KINDS)('answers another device about $name', async (kind) => {
  const { at, project } = linkedProject(kind);
  const file = at('link', kind.to === 'folder' ? 'file' : '');
  const known = kind.leads === 'inside' || kind.leads === 'outside';
  // One project that can't be placed takes nothing from the others.
  const roots = () => [at('link'), project];
  for (const [files, ok] of [
    ['owner', known],
    ['filtered', kind.leads === 'inside'],
  ] as const) {
    const reach = remoteReach({ roots, files, isSecret: () => false });
    expect(await reach.opens(at('own'))).toBe(true);
    // A project opened through the link itself is inside itself.
    const own = files === 'filtered' && kind.leads === 'outside';
    expect(await reach.opens(file), files).toBe(ok || own);
    if (ok || own) await (await reach.open(file, 'person')).close();
    else await expect(reach.open(file, 'person')).rejects.toThrow('do not have access');
    const listed = await reach.reads(at('link'), async () => ['one']);
    if (kind.to === 'folder') expect(listed).toEqual(ok || own ? ['one'] : null);
    // As an entry it can still be moved or deleted. Of the rest the check for Git's own files can't be sure.
    const taken = reach.takes(at('link'), 1000);
    if (known || kind.name.startsWith('a broken')) expect(await taken).toBe('yes');
    else await expect(taken).rejects.toThrow();
  }
});

it('says why a project without a place is not changed', async () => {
  const kind = LINK_KINDS.find((one) => one.leads === 'nowhere') as LinkKind;
  const { at } = linkedProject(kind);
  const why = "Conduit can't tell where this folder really is, so it won't change files here.";
  expect(await writeFile(at('link/file'), 'new', [at('link')])).toEqual({ ok: false, error: why });
  expect(await createFile(at('link/new'), [at('link')])).toEqual({ ok: false, error: why });
  expect(await createFile(at('new'), [at('link'), at()])).toMatchObject({ ok: true });
});

it('does not save an opened file whose place is no longer known', async () => {
  const kind = LINK_KINDS.find((one) => one.leads === 'nowhere') as LinkKind;
  const { at } = linkedProject(kind);
  const has = vi.fn(async () => true);
  const grants = { add: async () => {}, has, size: 1 };
  expect(await writeFile(at('link'), 'new', [], grants)).toMatchObject({ ok: false });
  expect(fs.lstatSync(at('link')).isSymbolicLink()).toBe(true);
});
