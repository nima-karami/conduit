import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { deepFile } from './deep-file';
import { testTempDir } from './temp-roots';

export interface LinkKind {
  name: string;
  /** Where `link` in the project leads. `unknown` opens, and the system doesn't say where. `nowhere` doesn't open. */
  leads: 'inside' | 'outside' | 'unknown' | 'nowhere';
  /** To a folder with a `file` in it, or to a file. */
  to: 'folder' | 'file';
  make(project: string, away: string): void;
}

const windows = process.platform === 'win32';
const link = (to: string, at: string) => fs.symlinkSync(to, at, windows ? 'junction' : null);

/** Every kind of link this system has. Windows without developer mode makes only junctions, which lead to folders. */
const kinds: (LinkKind | false)[] = [
  {
    name: 'a link to a folder inside',
    leads: 'inside',
    to: 'folder',
    make: (project) => link(path.join(project, 'dir'), path.join(project, 'link')),
  },
  {
    name: 'a link to a folder outside',
    leads: 'outside',
    to: 'folder',
    make: (project, away) => link(away, path.join(project, 'link')),
  },
  !windows && {
    name: 'a link to a file inside',
    leads: 'inside',
    to: 'file',
    make: (project) => link('dir/file', path.join(project, 'link')),
  },
  !windows && {
    name: 'a link to a file outside',
    leads: 'outside',
    to: 'file',
    make: (project, away) => link(path.join(away, 'file'), path.join(project, 'link')),
  },
  {
    name: 'a broken link to a place inside',
    leads: 'nowhere',
    to: 'folder',
    make: (project) => link(path.join(project, 'later'), path.join(project, 'link')),
  },
  {
    name: 'a broken link to a place outside',
    leads: 'nowhere',
    to: 'folder',
    make: (project, away) => link(path.join(away, 'later'), path.join(project, 'link')),
  },
  {
    name: 'a loop',
    leads: 'nowhere',
    to: 'folder',
    make: (project) => link(path.join(project, 'link'), path.join(project, 'link')),
  },
  !windows && {
    name: 'a chain that is too long',
    leads: 'nowhere',
    to: 'folder',
    make(project, away) {
      const steps = path.join(project, 'steps');
      fs.mkdirSync(steps);
      link(away, path.join(steps, '0'));
      for (let n = 1; n <= 70; n++) link(`${n - 1}`, path.join(steps, `${n}`));
      link('steps/70', path.join(project, 'link'));
    },
  },
  // Only a Mac has these.
  process.platform === 'darwin' && {
    name: 'a link to a folder outside, without permissions',
    leads: 'unknown',
    to: 'folder',
    make(project, away) {
      link(away, path.join(project, 'link'));
      execFileSync('/bin/chmod', ['-h', '000', path.join(project, 'link')]);
    },
  },
  !windows && {
    name: 'a link to a path that is too long to be named',
    leads: 'unknown',
    to: 'folder',
    make: (project, away) => deepFile(project, away),
  },
  !windows && {
    name: 'a link that goes up from another link',
    leads: 'unknown',
    to: 'folder',
    make(project, away) {
      deepFile(project, away);
      fs.unlinkSync(path.join(project, 'link'));
      fs.mkdirSync(path.join(away, 'side'));
      link(path.join(away, 'side'), path.join(project, 'sub'));
      // By its text it leads to this folder of the project.
      fs.mkdirSync(path.join(project, 'next/next/next'), { recursive: true });
      fs.writeFileSync(path.join(project, 'next/next/next/file'), 'own');
      link('sub/../next/next/next', path.join(project, 'link'));
    },
  },
];
export const LINK_KINDS = kinds.filter((kind) => kind !== false);

/** All there is below a folder, with links as links. */
export function treeOf(top: string): string[] {
  const seen: string[] = [];
  const add = (at: string, name: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const own = `${name}/${entry.name}`;
      const file = path.join(at, entry.name);
      seen.push(entry.isFile() ? `${own}=${fs.readFileSync(file, 'utf8')}` : own);
      if (entry.isDirectory() && Buffer.byteLength(file) < 900) add(file, own);
    }
  };
  add(top, '');
  return seen.sort();
}

/** A project with `own`, `dir/file` and `link`, and a folder outside it with a `file`. */
export function linkedProject(kind: LinkKind) {
  const [project, away] = ['links-project-', 'links-away-'].map((name) =>
    fs.realpathSync.native(testTempDir(name)),
  );
  fs.mkdirSync(path.join(project, 'dir'));
  for (const file of ['own', 'dir/file']) fs.writeFileSync(path.join(project, file), 'own');
  fs.writeFileSync(path.join(away, 'file'), 'theirs');
  kind.make(project, away);
  const at = (...parts: string[]) => path.join(project, ...parts);
  /** What a link to a deep folder leads to can't be listed by its name, only through the link. */
  const outside = () => [
    ...treeOf(away),
    ...(kind.leads === 'unknown' ? fs.readdirSync(at('link')).sort() : []),
    ...(kind.leads === 'unknown' ? [fs.readFileSync(at('link/file'), 'utf8')] : []),
  ];
  return { project, away, at, outside };
}
