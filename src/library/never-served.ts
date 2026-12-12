import * as fs from 'node:fs';
import * as path from 'node:path';
import { GIT_TIMEOUT, runGitBin } from '../git-exec';
import { isDenied } from '../network/fs-deny';
import { validRelative } from './library-path';

const secret =
  /^(?:\.env.*|.*\.(?:pem|key|p12|pfx)|id_rsa.*|id_ed25519.*|.*credentials.*|auth\.json|\.npmrc|\.netrc|\.pypirc)$/i;

const credentialStores = new Set(['.aws', '.azure', '.kube', '.mozilla', '.password-store']);
const credentialPaths = [
  ['.docker', 'config.json'],
  ['.config', 'gh'],
  ['.config', 'gcloud'],
  ['library', 'keychains'],
  ...['google-chrome', 'chromium', 'bravesoftware'].map((name) => ['.config', name]),
  ...['google', 'firefox', 'bravesoftware'].map((name) => ['library', 'application support', name]),
  ...['local', 'roaming'].flatMap((dir) => [
    ['appdata', dir, 'google', 'chrome'],
    ['appdata', dir, 'chromium'],
    ['appdata', dir, 'mozilla'],
    ['appdata', dir, 'bravesoftware'],
    ['appdata', dir, 'microsoft', 'edge'],
  ]),
];

export function neverServedReason(
  absPath: string,
  _sourceRoot: string,
): 'never_served' | undefined {
  const parts = absPath.replaceAll('\\', '/').toLowerCase().split('/');
  const checked = parts.map((part, i) => {
    if (part !== '.claude' && part !== '.codex') return part;
    if (
      parts[i + 1] === 'skills' ||
      (i === parts.length - 2 && /^(claude|agents)\.md$/i.test(parts[i + 1]))
    )
      return '';
    return part;
  });
  if (
    isDenied(checked.join('/')) ||
    parts.some(
      (part, i) =>
        part === 'node_modules' ||
        secret.test(part) ||
        credentialStores.has(part) ||
        credentialPaths.some((segments) =>
          segments.every((segment, offset) => parts[i + offset] === segment),
        ),
    )
  )
    return 'never_served';
}

interface Rule {
  pattern: RegExp;
  directory: boolean;
  negated: boolean;
}

function compileGlob(glob: string): RegExp {
  const anchored = glob.startsWith('/') || glob.includes('/');
  const tokens = glob.replace(/^\//, '').match(/\\.|\*\*\/|\*\*|\*|\?|\[[^\]]+\]|./g) ?? [];
  const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = tokens
    .map((token) => {
      if (token === '**/') return '(?:[^/]+/)*';
      if (token === '**') return '.*';
      if (token === '*') return '[^/]*';
      if (token === '?') return '[^/]';
      if (token.startsWith('[')) return `(?=[^/])${token.replace(/^\[!/, '[^')}`;
      return escaped(token.startsWith('\\') ? token.slice(1) : token);
    })
    .join('');
  return new RegExp(`${anchored ? '^' : '(?:^|/)'}${pattern}$`);
}

function rulesOf(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(?<!\\) +$/, '');
    if (!line || line.startsWith('#')) continue;
    const negated = line.startsWith('!');
    const directory = line.endsWith('/');
    const glob = line.slice(negated ? 1 : 0, directory ? -1 : undefined);
    try {
      rules.push({ pattern: compileGlob(glob), negated, directory });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return rules;
}

export type Exclusion = 'never_served' | 'excluded' | 'gitignored';
type Candidate = { abs: string; directory: boolean };

export function createSourcePolicy(
  root: string,
  excludes: string[],
  fileSource = false,
  signal?: AbortSignal,
) {
  const base = fileSource ? path.dirname(root) : root;
  const ownerRules = rulesOf(excludes.join('\n')).filter((rule) => !rule.negated);
  const git = async (): Promise<'repo' | 'plain' | 'unavailable'> => {
    let dir = base;
    while (!fs.existsSync(path.join(dir, '.git'))) {
      const parent = path.dirname(dir);
      if (dir === parent) return 'plain';
      dir = parent;
    }
    const result = await runGitBin('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: base,
      timeoutMs: GIT_TIMEOUT.metadata,
      signal,
    });
    return result.ok && result.stdout.trim() === 'true' ? 'repo' : 'unavailable';
  };
  const ignored = async (
    candidates: Candidate[],
    repo: Awaited<ReturnType<typeof git>>,
  ): Promise<Set<string>> => {
    if (!candidates.length) return new Set();
    if (repo === 'unavailable') return new Set(candidates.map(({ abs }) => abs));
    if (repo === 'repo') {
      const names = candidates.map(
        ({ abs, directory }) =>
          path.relative(base, abs).split(path.sep).join('/') + (directory ? '/' : ''),
      );
      const result = await runGitBin(
        'git',
        ['-c', 'core.fsmonitor=false', 'check-ignore', '--no-index', '-z', '--stdin'],
        {
          cwd: base,
          timeoutMs: GIT_TIMEOUT.metadata,
          signal,
          stdin: `${names.join('\0')}\0`,
        },
      );
      if (result.ok) {
        const matched = new Set(result.stdout.split('\0'));
        return new Set(candidates.filter((_, i) => matched.has(names[i])).map(({ abs }) => abs));
      }
      return result.code === 1 ? new Set() : new Set(candidates.map(({ abs }) => abs));
    }
    const cache = new Map<string, Rule[] | null>();
    return new Set(
      candidates
        .filter(({ abs, directory }) => {
          const parts = path.relative(base, abs).split(path.sep);
          const scoped: { rules: Rule[]; depth: number }[] = [];
          for (let depth = 0; depth < parts.length; depth++) {
            const dir = path.join(base, ...parts.slice(0, depth));
            if (!cache.has(dir)) cache.set(dir, readIgnore(dir));
            const rules = cache.get(dir);
            if (!rules) return true;
            scoped.push({ rules, depth });
            let blocked = false;
            const isDir = depth < parts.length - 1 || directory;
            for (const scope of scoped) {
              const rel = parts.slice(scope.depth, depth + 1).join('/');
              for (const rule of scope.rules) {
                if ((!rule.directory || isDir) && rule.pattern.test(rel)) blocked = !rule.negated;
              }
            }
            if (blocked) return true;
          }
          return false;
        })
        .map(({ abs }) => abs),
    );
  };

  function staticReason(abs: string, directory = false): Exclusion | undefined {
    const denied = neverServedReason(abs, root);
    if (denied) return denied;
    const rel = path.relative(base, abs).split(path.sep).join('/');
    if (!rel) return undefined;
    if (!validRelative(rel)) return 'never_served';
    const parts = rel.split('/');
    if (
      parts.some((_, i) =>
        ownerRules.some(
          (rule) =>
            (!rule.directory || i < parts.length - 1 || directory) &&
            rule.pattern.test(parts.slice(0, i + 1).join('/')),
        ),
      )
    )
      return 'excluded';
  }

  return { git, ignored, staticReason };
}

function readIgnore(dir: string): Rule[] | null {
  const filename = path.join(dir, '.gitignore');
  try {
    const stat = fs.lstatSync(filename);
    if (stat.isSymbolicLink()) return [];
    if (!stat.isFile() || stat.size > 1024 * 1024) return null;
    const fd = fs.openSync(
      filename,
      fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | (fs.constants.O_NOFOLLOW ?? 0),
    );
    try {
      const current = fs.fstatSync(fd);
      if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino) return null;
      const buffer = Buffer.alloc(stat.size + 1);
      const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
      if (count !== stat.size) return null;
      return rulesOf(buffer.subarray(0, count).toString('utf8'));
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
}
