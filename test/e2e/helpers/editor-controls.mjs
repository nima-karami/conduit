// Shared by the editor-controls scenarios: one echo agent on this computer and one on the other,
// so each agent control is driven the same way for both.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { logicalLines, openSession, pollUntil } from '../harness.mjs';
import { visibleBox } from './visible-box.mjs';

const ECHO_PROGRAM = String.raw`if(process.stdin.isTTY)process.stdin.setRawMode(true);process.stdout.write('E2E-READY\r\n');let l='';process.stdin.on('data',d=>{l+=d.toString().replace(/\x1b\[20[01]~/g,'');let i;while((i=l.search(/\r|\n/))>=0){const s=l.slice(0,i).trim();l=l.slice(i+1);if(s==='exit-23')process.exit(23);if(s)process.stdout.write('ECHO:'+s+'\r\n')}})`;

export const button = (root, label) => root.getByRole('button', { name: label, exact: true });
export const item = (root, label) => root.getByRole('menuitem', { name: label, exact: true });
export const agentRow = (page, id) => page.locator(`.sidebar .session[data-sessionid="${id}"]`);
export const logical = (page, id) => logicalLines(page, id);

export async function visibleControl(page, control, description) {
  await visibleBox(page, control, description);
  assert(await control.isEnabled(), `${description} is disabled`);
}

export async function eventually(check, message, timeout = 15000) {
  assert(await pollUntil(check, timeout), message);
}

// A launcher that reads whole lines, the same on both computers.
export const LINE_AGENT = {
  id: 'e2e-line',
  label: 'Lines',
  command: process.execPath,
  args: ['-e', ECHO_PROGRAM],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
};

export function makeRepo(folder, branch) {
  mkdirSync(folder, { recursive: true });
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Conduit Test', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd: folder, stdio: 'pipe' },
    );
  git('init', '-q', '-b', branch);
  // A Windows runner converts line endings on checkout, and a discard has to give back these bytes.
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(folder, 'kept.txt'), 'first\n');
  git('add', '.');
  git('commit', '-qm', `first on ${branch}`);
}

export async function localEcho(page, home) {
  // Terminals register here only if it exists when they mount.
  await page.evaluate(() => {
    window.__terms ??= {};
  });
  const id = await openSession(page, { path: home, agentId: LINE_AGENT.id });
  await page
    .getByRole('radiogroup', { name: 'View', exact: true })
    .getByRole('radio', { name: 'Editor', exact: true })
    .click();
  await agentRow(page, id).waitFor();
  const name = (await agentRow(page, id).locator('.session__name').innerText()).trim();
  return {
    tag: 'local',
    id,
    name,
    folder: home.split('/').pop(),
    machine: '',
    branch: 'local-branch',
  };
}

export async function remoteEcho(page, { peer, remote, bName }, home) {
  const name = 'Far agent';
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: LINE_AGENT.id,
    home,
    name,
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  const id = `machine:${remote}:${sessionId}`;
  const row = agentRow(page, id);
  await row.waitFor({ timeout: 30000 });
  await row.click();
  await eventually(
    async () => (await logical(page, id))?.some((line) => line.includes('E2E-READY')),
    'The other computer’s agent never attached its terminal',
    30000,
  );
  return { tag: 'remote', id, name, folder: 'far', machine: bName, branch: 'far-branch' };
}

// A menu row's accessible name ends with its key hint.
export const menuEntry = (page, label) =>
  page.getByRole('menuitem').filter({ has: page.getByText(label, { exact: true }) });
export async function menuOn(page, target, label, position) {
  await target.click({ button: 'right', position });
  await menuEntry(page, label).click();
}

/** A product fault is recorded and the walk goes on, so one does not hide the next. */
export function findings(shots) {
  const found = [];
  const finding = async (page, what, check) => {
    try {
      await check();
    } catch (error) {
      await page.screenshot({ path: `.autoloop/runs/${shots}-${found.length}.png` });
      console.log(`[phase] FAILED ${what}: ${error.message.split('\n').slice(0, 3).join(' ')}`);
      found.push(`${what}: ${error.message}`);
      await page.keyboard.press('Escape');
    }
  };
  return { found, finding };
}
