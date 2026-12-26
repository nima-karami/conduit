import assert from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, phase, pollUntil, REPO } from '../../harness.mjs';
import { showMachines } from '../../helpers/dashboard.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

let exit = 0;
let launcher;
try {
  await twoEngines(
    'remote-restart-banner',
    async ({ page, peer, bName }) => {
      const added = await peer.c2.call('launchers.addCustom', {
        commandLine: JSON.stringify(launcher),
        label: 'Test Claude',
      });
      assert(added.id, JSON.stringify(added));
      const home = join(peer.work, 'restart-home');
      const attached = join(peer.work, 'old-folder');
      mkdirSync(home);
      mkdirSync(attached);
      const { sessionId } = await peer.c2.call('sessions.create', {
        agentId: added.id,
        home,
        name: 'Remote Claude',
        roots: [attached],
      });
      assert((await peer.c2.call('sessions.start', { sessionId })).ok);
      const session = async () =>
        (await peer.c2.call('events.subscribe')).sessions.find((s) => s.id === sessionId);
      const before = (await session()).runtime.generation;
      assert(before > 0);
      const { content } = await showMachines(page);
      await content
        .getByRole('article', { name: bName, exact: true })
        .getByRole('button', { name: 'Remote Claude', exact: true })
        .click();

      phase('an owner device sees the folder-change warning and confirms Restart');
      const edit = await peer.c2.call('sessions.mutate', {
        sessionId,
        mutation: { op: 'removeRoot', path: attached },
      });
      assert(edit.ok, JSON.stringify(edit));
      const banner = page.locator('.scope-banner');
      const restart = banner.getByRole('button', { name: 'Restart claude', exact: true });
      await restart.click();
      assert.equal((await session()).runtime.generation, before);
      await banner.getByRole('button', { name: 'Restart', exact: true }).click();
      assert(
        await pollUntil(async () => (await session()).runtime.generation > before, 30000),
        'The other computer did not start a new generation.',
      );
      await banner.waitFor({ state: 'hidden' });
      const error = page.getByText(/Restart timed out|The agent could not restart/);
      const announcedFailure = await error.waitFor({ timeout: 10500 }).then(
        () => true,
        (failure) => {
          if (failure.name !== 'TimeoutError') throw failure;
          return false;
        },
      );
      assert(!announcedFailure, 'A completed restart showed an error.');

      if (process.platform !== 'win32') {
        phase('show the reason when the home disappears during confirmation');
        const newRoot = join(peer.work, 'later-folder');
        mkdirSync(newRoot);
        const addedRoot = await peer.c2.call('sessions.mutate', {
          sessionId,
          mutation: { op: 'addRoot', path: newRoot },
        });
        assert(addedRoot.ok, JSON.stringify(addedRoot));
        const generation = (await session()).runtime.generation;
        await restart.click();
        const movedHome = join(peer.work, 'temporarily-moved-home');
        renameSync(home, movedHome);
        try {
          await peer.c2.call('folders.suspect', { sessionId, path: home });
          assert(await pollUntil(async () => (await session()).homeMissing, 10000));
          await banner.getByRole('button', { name: 'Restart', exact: true }).click();
          await page.getByText('The agent could not restart.', { exact: true }).waitFor();
          assert.equal((await session()).runtime.generation, generation);
        } finally {
          renameSync(movedHome, home);
        }
      }
    },
    {
      prepareHome(home) {
        const fixture = join(REPO, 'test', 'e2e', 'fixtures', 'fake-claude.mjs');
        const windows = process.platform === 'win32';
        launcher = join(home, windows ? 'claude.cmd' : 'claude');
        const quote = (word) => "'" + word.replaceAll("'", "'\"'\"'") + "'";
        writeFileSync(
          launcher,
          windows
            ? `@"${process.execPath}" "${fixture}" %*\r\n`
            : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture)} "$@"\n`,
          { mode: 0o700 },
        );
      },
    },
  );
} catch (error) {
  console.error(error);
  exit = 1;
}
await finishScenario(exit);
