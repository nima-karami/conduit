/**
 * This computer's folders through `window.agentDeck.folders`: preload, main, the engine over the
 * local pipe, and the engine's folder process. The browser built on it has its own scenario.
 */

import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, fixtureMkdtemp, openSession, runScenario } from '../../harness.mjs';

const root = realpathSync(fixtureMkdtemp('conduit-local-folders-'));
mkdirSync(join(root, '東京 team', 'site'), { recursive: true });
mkdirSync(join(root, '.hidden'));
writeFileSync(join(root, 'file.txt'), '');

runScenario('local-folders', async ({ page, log }) => {
  const call = (name, ...args) =>
    page.evaluate(([n, a]) => window.agentDeck.folders[n](...a), [name, args]);
  const names = async (hidden) =>
    (await call('list', { path: root, hidden })).value.entries.map((e) => e.name);

  assert((await names(false)).join() === '東京 team', 'only the visible folder is listed');
  assert(
    (await names(true)).join() === '.hidden,東京 team',
    'hidden folders are listed on request',
  );

  const gone = await call('list', { path: join(root, 'gone'), hidden: false });
  assert(!gone.ok && gone.error === 'not-found', 'a missing folder is not-found');
  const file = await call('list', { path: join(root, 'file.txt'), hidden: false });
  assert(!file.ok && file.error === 'not-a-folder', 'a file is not-a-folder');
  log('listing ✓');

  const id = crypto.randomUUID();
  const found = await call('search', { id, under: root, text: 'SITE', hidden: false });
  assert(found.value.matches[0]?.path === join(root, '東京 team', 'site'), 'search finds it');
  const made = await call('create', { parent: root, name: 'new one' });
  assert(made.ok && existsSync(join(root, 'new one')), 'a folder is made');
  const again = await call('create', { parent: root, name: 'new one' });
  assert(!again.ok && again.error === 'exists', 'the same name is refused');
  log('search and new folder ✓');

  await openSession(page, { path: root });
  const recent = await call('recent');
  // The session was opened with forward slashes, which Windows also takes.
  assert(
    recent.value.last.replaceAll('\\', '/') === root.replaceAll('\\', '/'),
    `the last folder is the one just used: ${recent.value.last}`,
  );
  const details = await call('details', { paths: [root, join(root, '東京 team')] });
  assert(details.value.map((d) => d.agents).join() === '1,0', 'one agent runs in the folder');
  log('recent and details ✓');
});
