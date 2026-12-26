import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultShellAgent, finishScenario, phase } from '../../harness.mjs';
import { secondEngineEditor } from '../../helpers/second-engine-editor.mjs';

function fixture(work) {
  const git = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(work, 'terminal-peer.txt'), 'Peer terminal path contents\n');
  writeFileSync(join(work, 'terminal-osc8.txt'), 'Peer OSC 8 contents\n');
  // A shell's own echo can't print an escape the same way on every OS.
  const link = pathToFileURL(join(work, 'terminal-osc8.txt')).href;
  writeFileSync(
    join(work, 'print-link.cjs'),
    `process.stdout.write(${JSON.stringify(`\x1b]8;;${link}\x1b\\Open peer note\x1b]8;;\x1b\\\n`)});\n`,
  );
  git('add', '--', 'terminal-peer.txt', 'terminal-osc8.txt');
  git(
    '-c',
    'user.name=Conduit Test',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Remote terminal commit',
  );
  return { commit: git('rev-parse', 'HEAD') };
}

async function run({ page, data }) {
  const terminal = page.locator('.xterm:visible').first();
  async function clickPrintedLink(label, command) {
    await page.locator('.tab[data-tabid="__terminal__"]').click();
    await terminal.click();
    await page.keyboard.type(command);
    await page.keyboard.press('Enter');
    const position = await page.waitForFunction(
      (label) => {
        const term = Object.values(window.__terms ?? {}).find(
          (term) => term.element?.offsetWidth > 0,
        );
        if (!term) return false;
        const buffer = term.buffer.active;
        for (let y = buffer.length - 1; y >= buffer.viewportY; y--) {
          if (buffer.getLine(y)?.translateToString(true).trim() !== label) continue;
          const screen = term.element.querySelector('.xterm-screen')?.getBoundingClientRect();
          if (!screen?.width || y - buffer.viewportY >= term.rows) return false;
          return {
            x: screen.x + (Math.floor(label.length / 2) + 0.5) * (screen.width / term.cols),
            y: screen.y + (y - buffer.viewportY + 0.5) * (screen.height / term.rows),
          };
        }
        return false;
      },
      label,
      { timeout: 15000 },
    );
    const { x, y } = await position.jsonValue();
    await position.dispose();
    await page.mouse.move(x, y - 20);
    await page.mouse.move(x, y, { steps: 4 });
    await terminal.locator('.xterm-cursor-pointer').waitFor({ timeout: 12000 });
    await page.mouse.click(x, y);
  }

  // The viewer's own agent: nobody else holds it, so typing needs no Take control.
  await terminal.waitFor();
  // The agent's Git roots take part in finding a path, so their arrival looks every link up again;
  // a click in that instant meets plain text.
  await page.locator('[data-status-item="branch"]').waitFor();

  phase('open a file from its ordinary path in the remote terminal');
  await clickPrintedLink('./terminal-peer.txt', 'echo ./terminal-peer.txt');
  await page
    .locator('.monaco-editor .view-lines')
    .getByText('Peer terminal path contents')
    .waitFor();

  phase('open a file through a remote OSC 8 terminal link');
  await clickPrintedLink('Open peer note', 'node print-link.cjs');
  await page.locator('.monaco-editor .view-lines').getByText('Peer OSC 8 contents').waitFor();

  phase('open Review for a commit printed by the remote terminal');
  await clickPrintedLink(data.commit, `echo ${data.commit}`);
  await page
    .getByRole('button', { name: 'Review source', exact: true })
    .filter({ hasText: data.commit.slice(0, 7) })
    .waitFor({ timeout: 15000 });
}

let code = 0;
try {
  await secondEngineEditor('remote-editor-terminal-links', {
    fixture,
    run,
    agentId: defaultShellAgent(),
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
