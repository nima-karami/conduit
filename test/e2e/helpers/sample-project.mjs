/**
 * A small Git project for scenarios that need a folder to work in. NOT a scenario. It is laid out
 * like this repository, so a tree, search, history or link scenario finds what it looks for without
 * depending on what the repository holds today.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fixtureMkdtemp } from '../harness.mjs';
import { commitBase, git } from './changes-fixture.mjs';

const COMPONENTS = [
  'account-menu',
  'command-palette',
  'editor-surface',
  'file-explorer',
  'find-widget-host',
  'history-ledger',
  'keyboard-shortcuts',
  'machine-switcher',
  'notification-center',
  'review-comments',
  'session-sidebar',
  'settings-dialog',
  'terminal-pane-host',
  'workspace-layout',
];

const pascal = (name) => name.replace(/(^|-)(\w)/g, (_, _dash, letter) => letter.toUpperCase());
const component = (name) =>
  `// ${pascal(name)}\nexport const label = "${name}";\nexport function ${pascal(name)}() {\n  const text = label;\n  return <p>{text}</p>;\n}\n`;

const release = (version) =>
  `## [${version}]\n\n### Added\n\n- The **first** change of ${version}, with \`code\`.\n\n### Fixed\n\n- The second change of ${version}.\n\nWhat the release is about, in the words of the notes.\n`;

const files = () => ({
  'README.md': '# Sample project\n\nWhat the project is for.\n',
  'CHANGELOG.md': `# Changelog\n\n${Array.from({ length: 12 }, (_, i) => release(`1.${12 - i}.0`)).join('\n')}`,
  'package.json': `${JSON.stringify({ name: 'sample-project', version: '1.12.0', private: true }, null, 2)}\n`,
  'docs/first/report.md': '# First report\n',
  'docs/second-run/report.md': '# Second report\n',
  'apps/desktop/main/main.ts': 'export const main = "desktop";\n',
  'apps/engine/main.ts': 'export const main = "engine";\n',
  'apps/engine/agent-identity/identity.ts': 'export const identity = "agent";\n',
  'packages/protocol/protocol.ts': 'export type Message = { type: string };\n',
  'packages/client/agent-setup/setup.ts': 'export const setup = true;\n',
  'packages/client/shell/right-pane.tsx': 'export const nextStatusText = "Files";\n',
  'packages/client/app.tsx': `${COMPONENTS.map((name) => `import { ${pascal(name)} } from './${name}';`).join('\n')}\n\n// The whole window.\nexport function App() {\n  const title = "Sample";\n  const parts = [${COMPONENTS.map(pascal).join(', ')}];\n  return <main title={title}>{parts.map((Part) => <Part key={Part.name} />)}</main>;\n}\n`,
  ...Object.fromEntries(COMPONENTS.map((name) => [`packages/client/${name}.tsx`, component(name)])),
});

/** Commits that touch no file, through one Git process: hundreds take a moment, not a minute. */
function addHistory(root, count) {
  const tip = git(root, 'rev-parse', 'HEAD');
  const start = Math.floor(Date.now() / 1000) - count;
  const stream = Array.from({ length: count }, (_, i) => {
    const subject = `Change number ${i + 1}`;
    const from = i === 0 ? `from ${tip}\n` : '';
    return `commit refs/heads/main\ncommitter e2e <e2e@conduit.test> ${start + i} +0000\ndata ${subject.length}\n${subject}\n${from}`;
  }).join('\n');
  execFileSync('git', ['fast-import', '--quiet'], { cwd: root, input: `${stream}\n` });
}

/**
 * @param {{ history?: number }} [opts] `history`: this many more commits below the newest two
 * @returns {string} the project's root: at least three commits on `main`, a branch and a tag
 */
export function sampleProject({ history = 0 } = {}) {
  // Windows can hand out a short 8.3 path here, which the app would show and report as the long one.
  const root = realpathSync.native(fixtureMkdtemp('sample-project-'));
  for (const [path, text] of Object.entries(files())) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  git(root, 'init', '-q');
  // Git for Windows would warn about the line ending of every file, in every scenario's log.
  git(root, 'config', 'core.autocrlf', 'false');
  commitBase(root);
  git(root, 'branch', '-M', 'main');
  git(root, 'tag', 'v1.12.0');
  git(root, 'branch', 'topic');
  if (history > 0) addHistory(root, history);
  for (const name of ['first', 'second-run']) {
    writeFileSync(join(root, `docs/${name}/report.md`), `# ${name}\n\nMore to read.\n`);
    git(root, 'commit', '-qam', `Extend the ${name} report`);
  }
  return root;
}
