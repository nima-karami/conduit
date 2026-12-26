/**
 * The engine reads, writes and watches a project's plans for this computer's windows (plan 2026-12-22-one-network,
 * lane C), so a window has to keep getting them when the engine restarts:
 *   - a plan that an agent writes arrives, before the restart and after it, without the window asking again;
 *   - what changed while the engine was away arrives too;
 *   - an edit made after the restart is on disk;
 *   - text typed while the engine is stopped stays on the page and reaches the file once it is back;
 *   - comments that can't be read are never replaced, and the window hears why.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, openSession, phase, removeDir, runScenario } from '../../harness.mjs';
import { sessions, until } from '../../helpers/conduit-mcp-helpers.mjs';
import { enginePid, restartEngine } from '../../helpers/engine-process.mjs';

const root = mkdtempSync(join(tmpdir(), 'conduit-documents-'));
const plans = join(root, '.conduit', 'plans');
const planFile = join(plans, 'work.md');
const commentsFile = join(plans, 'work.comments.json');
mkdirSync(plans, { recursive: true });

const agentWrites = (title) => writeFileSync(planFile, `# ${title}\n`);
const post = (page, message) => page.evaluate((m) => window.agentDeck.post(m), message);
const shown = (page) => page.evaluate(() => window.__documents);
const shows = (page, title) =>
  until(async () => (await shown(page)).plan === `# ${title}\n`, 30_000);

await runScenario('documents-engine-restart', async ({ page, userDataDir }) => {
  agentWrites('first');
  await openSession(page, { path: root });
  await page.evaluate(() => {
    window.__documents = { plan: null, errors: [] };
    window.agentDeck.subscribe((m) => {
      if (m.type === 'plan:doc') window.__documents.plan = m.markdown;
      if (m.type === 'plan:error') window.__documents.errors.push(m.message);
    });
  });

  phase('an agent writes');
  await post(page, { type: 'plan:load', root, slug: 'work' });
  assert(await shows(page, 'first'), `not loaded: ${JSON.stringify(await shown(page))}`);
  agentWrites('second');
  assert(await shows(page, 'second'), `not told: ${JSON.stringify(await shown(page))}`);

  phase('the engine restarts');
  await restartEngine(userDataDir);
  agentWrites('while it was away');
  assert(
    await shows(page, 'while it was away'),
    `not told after the restart: ${JSON.stringify(await shown(page))}`,
  );
  agentWrites('later');
  assert(await shows(page, 'later'), `no longer watched: ${JSON.stringify(await shown(page))}`);

  phase('an edit');
  const edit = { type: 'plan:write', root, slug: 'work', base: '# later\n', markdown: '# mine\n' };
  await post(page, edit);
  const onDisk = () => readFileSync(planFile, 'utf8');
  assert(await until(() => onDisk() === '# mine\n', 15_000), `not saved: ${onDisk()}`);

  if (process.platform !== 'win32') {
    phase('typed text survives an engine that is stopped');
    agentWrites('to open');
    const toast = page.locator('.toast', { hasText: 'Agent updated plan work' });
    await toast.locator('.toast__action', { hasText: 'Open' }).first().click();
    const editor = page.locator('.plan__editor');
    const heading = editor.locator('h1', { hasText: 'to open' });
    await heading.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    const typed = 'typed while the engine was stopped';
    const onPage = () => until(async () => (await editor.innerText()).includes(typed), 10_000);
    const pid = await enginePid(userDataDir);
    process.kill(pid, 'SIGSTOP');
    let killed = false;
    try {
      await page.keyboard.type(typed);
      assert(await onPage(), 'the editor did not take the text');
      await page.locator('.tabbar [data-tabid="__terminal__"]').click();
      await editor.waitFor({ state: 'detached' });
      await page.locator('.tabbar [role="tab"]', { hasText: 'work' }).click();
      assert(await onPage(), 'the text was gone when the plan was opened again');
      assert(!onDisk().includes(typed), 'the stopped engine cannot have saved it');
      process.kill(pid, 'SIGKILL');
      killed = true;
    } finally {
      if (!killed) process.kill(pid, 'SIGCONT');
    }
    assert(await until(() => onDisk().includes(typed), 40_000), `not saved: ${onDisk()}`);
    assert(await onPage(), 'the text left the page after the engine came back');
  }

  phase('comments that are broken');
  writeFileSync(commentsFile, '{ broken');
  const patch = { type: 'delete', id: 'none' };
  await post(page, { type: 'plan:setComments', root, slug: 'work', patch });
  const heard = async () =>
    (await shown(page)).errors.some((text) => text.includes('work.comments.json'));
  assert(await until(heard, 15_000), `not told why: ${JSON.stringify(await shown(page))}`);
  const kept = readFileSync(commentsFile, 'utf8');
  assert(kept === '{ broken', `replaced: ${kept}`);
  // Windows cannot remove the folder an agent's shell is still in.
  for (const { id } of await sessions(page)) await post(page, { type: 'kill', id });
  const ended = async () => (await sessions(page)).length === 0;
  assert(await until(ended, 15_000), `still running: ${JSON.stringify(await sessions(page))}`);
  await removeDir(root, { budgetMs: 10_000 });
});
