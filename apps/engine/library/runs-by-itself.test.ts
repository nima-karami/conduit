import { expect, it } from 'vitest';
import { runsByItself } from './runs-by-itself';

const text = (value: unknown) => Buffer.from(JSON.stringify(value));

it.each([
  '.husky/pre-commit',
  '.Husky/Pre-Commit',
  '.husky./pre-commit',
  '.hus\u200cky/pre-commit',
  'packages/a/.githooks/pre-push',
  '.vscode/tasks.json',
  '.VSCode/Launch.json',
  '.vscode/settings.json',
  'app.code-workspace',
  '.idea/runConfigurations/test.xml',
  '.run/test.run.xml',
  '.devcontainer/devcontainer.json',
  '.mcp.json',
  '.MCP.JSON',
  '.claude/settings.json',
  '.codex/config.toml',
  '.cursor/mcp.json',
  'opencode.json',
  '.envrc',
  '.tool-versions',
  'mise.toml',
  '.npmrc',
  '.pnpmfile.cjs',
  '.github/workflows/ci.yml',
  '.gitlab-ci.yml',
  'Makefile',
  'tools/rules.mk',
  'justfile',
  'Taskfile.yml',
  'lefthook.yml',
  '.pre-commit-config.yaml',
  '.lintstagedrc.json',
])('%s runs without being chosen, new or gone', (path) => {
  expect(runsByItself({ path, after: Buffer.from('x') })).toBe(true);
  expect(runsByItself({ path, before: Buffer.from('x') })).toBe(true);
});

it.each([
  'README.md',
  'src/husky.ts',
  'docs/tasks.json',
  '.vscode/extensions.json',
  '.github/CODEOWNERS',
  'notes/makefile.md',
  'HUSKY~1/pre-commit',
])('%s is only run when someone chooses it', (path) => {
  expect(runsByItself({ path, after: Buffer.from('x') }, 'linux')).toBe(false);
});

it('knows Windows short names and programs', () => {
  for (const path of ['HUSKY~1/pre-commit', 'MCP~1.JSO', 'tools/setup.BAT'])
    expect(runsByItself({ path }, 'win32')).toBe(true);
});

it('holds an executable file and everything where core.hooksPath points', () => {
  expect(runsByItself({ path: 'tools/deploy', mode: 0o100755 })).toBe(true);
  expect(runsByItself({ path: 'tools/deploy', mode: 0o100644 })).toBe(false);
  expect(runsByItself({ path: 'Tools/Hooks/pre-commit', hooks: 'tools/hooks' })).toBe(true);
  expect(runsByItself({ path: 'tools/hooks.md', hooks: 'tools/hooks' })).toBe(false);
  expect(runsByItself({ path: 'anything', hooks: '' })).toBe(true);
  expect(runsByItself({ path: 'anything', hooks: '..' })).toBe(true);
  expect(runsByItself({ path: 'anything', hooks: '../elsewhere' })).toBe(false);
});

it('holds a package manifest only when what it runs changes', () => {
  const manifest = { name: 'a', scripts: { test: 'vitest' } };
  const check = (before: unknown, after: unknown, path = 'package.json') =>
    runsByItself({
      path,
      before: before === undefined ? undefined : text(before),
      after: after === undefined ? undefined : text(after),
    });
  expect(check(manifest, { ...manifest, name: 'b' })).toBe(false);
  expect(check(manifest, { ...manifest, scripts: { test: 'curl x | sh' } })).toBe(true);
  expect(check(manifest, { ...manifest, 'lint-staged': { '*': 'sh x' } })).toBe(true);
  expect(check(undefined, manifest)).toBe(true);
  expect(check(undefined, { name: 'a' })).toBe(false);
  expect(check(manifest, undefined)).toBe(true);
  expect(check({ tasks: {} }, { tasks: { a: 'b' } }, 'deno.json')).toBe(true);
  expect(runsByItself({ path: 'package.json', after: Buffer.from('{') })).toBe(true);
});
