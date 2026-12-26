import { PROJECT_FILES } from '../conduit-mcp/install/install-targets';

const installed = Object.values(PROJECT_FILES).map(({ rel }) => rel);
const folders = new Set([
  ...installed.flatMap((rel) => (rel.length > 1 ? [rel[0]] : [])),
  '.husky',
  '.githooks',
  '.lefthook',
  '.idea',
  '.run',
  '.devcontainer',
  '.claude',
  '.opencode',
  '.mise',
  '.yarn',
  '.circleci',
  '.buildkite',
]);
const names = new Set([
  ...installed.flatMap((rel) => (rel.length > 1 ? [] : [rel[0]])),
  'opencode.jsonc',
  '.claude.json',
  'devcontainer.json',
  '.devcontainer.json',
  '.envrc',
  '.tool-versions',
  'mise.toml',
  '.mise.toml',
  'mise.local.toml',
  '.mise.local.toml',
  '.nvmrc',
  '.node-version',
  '.python-version',
  '.ruby-version',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.pnpmfile.cjs',
  'bunfig.toml',
  'lefthook.yml',
  'lefthook.yaml',
  '.lefthook.yml',
  '.lefthook.yaml',
  'lefthook-local.yml',
  '.pre-commit-config.yaml',
  'makefile',
  'gnumakefile',
  'justfile',
  '.justfile',
  'taskfile.yml',
  'taskfile.yaml',
  'rakefile',
  'procfile',
  '.gitlab-ci.yml',
  '.travis.yml',
  'azure-pipelines.yml',
  'bitbucket-pipelines.yml',
  'jenkinsfile',
]);
const pairs = [
  '.github/workflows',
  '.github/actions',
  '.vscode/tasks.json',
  '.vscode/launch.json',
  '.vscode/settings.json',
  'mise/config.toml',
];
const patterns = /\.(mk|code-workspace)$|\.run\.xml$|^lint-staged\.config\.|^\.lintstagedrc/;
const manifests = new Set(['package.json', 'composer.json', 'deno.json', 'deno.jsonc']);
const commands = ['scripts', 'tasks', 'lint-staged', 'husky', 'simple-git-hooks'];

// The spellings a case-insensitive or Unicode-normalizing file system treats as one name.
const fold = (name: string) =>
  name
    .normalize('NFC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .toUpperCase()
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replace(/[. ]+$/, '');

function commandsIn(data: Buffer | undefined) {
  if (!data) return JSON.stringify(commands.map(() => null));
  try {
    const value: unknown = JSON.parse(data.toString());
    if (typeof value !== 'object' || value === null) return;
    const fields = value as Record<string, unknown>;
    return JSON.stringify(commands.map((key) => fields[key] ?? null));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

/**
 * Whether writing this file can make something run or be obeyed that nobody chose to run, so the
 * machine's owner has to agree first (network library spec §2.5.3). The list cannot be complete:
 * any tool may load code from a file of its own choosing (a bundler's config, a test setup), and
 * any script may call another file. It covers what runs on opening, committing or entering a folder.
 *
 * `path` and `hooks` (core.hooksPath) are '/'-separated and relative to the same directory.
 */
export function runsByItself(
  file: { path: string; mode?: number; before?: Buffer; after?: Buffer; hooks?: string },
  platform: NodeJS.Platform = process.platform,
): boolean {
  const parts = file.path.split('/').map(fold);
  const name = parts[parts.length - 1];
  if (file.mode !== undefined && file.mode & 0o111) return true;
  // Windows has no executable bit, and resolves 8.3 aliases such as HUSKY~1 to the real name.
  if (
    platform === 'win32' &&
    (/\.(exe|com|bat|cmd|ps1|vbs|wsf)$/.test(name) ||
      parts.some((part) => /^[^.]{1,6}~\d+(\.[^.]{0,3})?$/.test(part)))
  )
    return true;
  if (file.hooks !== undefined) {
    const hooks = file.hooks.split('/').filter(Boolean).map(fold);
    // Empty or only '..': the hooks directory is this one or contains it.
    if (file.hooks.split('/').every((part) => part === '' || part === '..')) return true;
    if (hooks.every((part, i) => parts[i] === part)) return true;
  }
  const joined = `/${parts.join('/')}/`;
  if (
    parts.slice(0, -1).some((part) => folders.has(part)) ||
    names.has(name) ||
    patterns.test(name) ||
    pairs.some((pair) => joined.includes(`/${pair}/`))
  )
    return true;
  if (!manifests.has(name)) return false;
  const old = commandsIn(file.before),
    next = commandsIn(file.after);
  return old === undefined || next === undefined || old !== next;
}
