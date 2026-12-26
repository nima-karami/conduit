/**
 * Build (once per run) a throwaway git repo with enough shape to exercise every visual
 * surface: real history and a dirty worktree covering all four status letters.
 *
 * Lives outside the repo (os.tmpdir) so a screenshot run never dirties the checkout.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'conduit-visual-fixture');

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();

const FILES = {
  'README.md': '# demo-repo\n\nA fixture repository for Conduit visual verification.\n',
  'package.json': '{\n  "name": "demo-repo",\n  "version": "1.0.0"\n}\n',
  'AGENTS.md': '# Agents\n\nSee CLAUDE.md.\n',
  '.gitignore': 'node_modules\ndist\n',
  'webview/app.tsx': 'export function App() {\n  return <div className="shell" />;\n}\n',
  'webview/sidebar.tsx':
    'export function Sidebar() {\n  return <aside className="sidebar" />;\n}\n',
  'webview/icons.tsx': 'export const IconSearch = () => null;\n',
  'webview/styles.css': ':root {\n  --bg: #131419;\n}\n',
  'webview/themes.ts': "export const THEMES = [{ id: 'liquid-night', label: 'Liquid Night' }];\n",
  'src/protocol.ts': 'export type Msg = { type: string };\n',
  'src/session-icon.ts': "export const iconFor = () => 'terminal';\n",
  'docs/CHANGELOG.md': '# Changelog\n\n## 0.1.0\n\n- first cut\n',
};

/**
 * @param {{ fresh?: boolean }} [opts]
 * @returns {string} Absolute path to the fixture repo (forward slashes).
 */
export function ensureFixtureRepo({ fresh = false } = {}) {
  if (fresh) rmSync(ROOT, { recursive: true, force: true });
  if (existsSync(join(ROOT, '.git'))) return ROOT.replace(/\\/g, '/');

  mkdirSync(ROOT, { recursive: true });
  git(ROOT, 'init', '-q', '-b', 'main');
  git(ROOT, 'config', 'user.email', 'fixture@conduit.local');
  git(ROOT, 'config', 'user.name', 'Conduit Fixture');

  const write = (rel, body) => {
    const abs = join(ROOT, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, body);
  };

  for (const [rel, body] of Object.entries(FILES)) write(rel, body);
  git(ROOT, 'add', '-A');
  git(ROOT, 'commit', '-qm', 'chore: scaffold the workspace');

  // A few commits so History has lanes and the graph is worth looking at.
  const commits = [
    [
      'webview/styles.css',
      ':root {\n  --bg: #131419;\n  --panel: #1b1d24;\n}\n',
      'feat(theme): panel token',
    ],
    [
      'webview/sidebar.tsx',
      'export function Sidebar() {\n  return <aside className="sidebar" data-live />;\n}\n',
      'feat(sessions): live marker on the rail',
    ],
    [
      'src/session-icon.ts',
      "export const iconFor = (busy: boolean) => (busy ? 'spinner' : 'terminal');\n",
      'feat(status): busy glyph',
    ],
    [
      'docs/CHANGELOG.md',
      '# Changelog\n\n## 0.2.0\n\n- status system\n\n## 0.1.0\n\n- first cut\n',
      'docs: changelog 0.2.0',
    ],
  ];
  for (const [rel, body, msg] of commits) {
    write(rel, body);
    git(ROOT, 'add', '-A');
    git(ROOT, 'commit', '-qm', msg);
  }

  // Dirty worktree covering every status letter the Changes rail renders: M A D U.
  write(
    'README.md',
    '# demo-repo\n\n> Revamp in progress.\n\nA fixture repository for Conduit visual verification.\n',
  );
  write(
    'webview/app.tsx',
    'export function App() {\n  // reworked shell\n  return <div className="shell" data-theme="liquid-night" />;\n}\n',
  );
  write(
    'src/feature-flags.ts',
    'export const FLAGS = {\n  newSessionRail: true,\n  compactReview: false,\n};\n',
  );
  git(ROOT, 'add', 'src/feature-flags.ts');
  git(ROOT, 'rm', '-q', 'AGENTS.md');
  write('NOTES.md', '# Scratch notes\n\n- new sidebar rail\n- review pane density\n');

  return ROOT.replace(/\\/g, '/');
}

export const FIXTURE_ROOT = ROOT.replace(/\\/g, '/');
