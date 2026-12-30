import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  finishScenario,
  openChangesTab,
  openFileSearch,
  openHistory,
  openReview,
  phase,
  pollUntil,
  showRightView,
} from '../../harness.mjs';
import { publishedAgent, twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

async function workbench({ cloud, peer, directory }) {
  const file = 'peer-only-notes.txt';
  const git = (...args) => execFileSync('git', args, { cwd: peer.work, stdio: 'pipe' });
  git('init');
  writeFileSync(join(peer.work, file), 'Original peer text\n');
  git('add', '--', file);
  git(
    '-c',
    'user.name=Conduit Test',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-m',
    'Peer-only initial commit',
  );
  writeFileSync(join(peer.work, file), 'PeerOnlySearchMarker\n');
  await publishedAgent({ peer, directory }, { name: 'Peer workbench' });
  await webAccount(
    'remote-workbench',
    async ({ page, login }) => {
      await login();
      await page
        .getByRole('region', { name: 'Agents', exact: true })
        .locator('.agent-row')
        .filter({ hasText: 'Peer workbench' })
        .click();

      phase('Quick Open indexes a file on the connected machine');
      await showRightView(page, 'files');
      await page.getByRole('button', { name: /Search sessions, agents, files/i }).focus();
      await page.keyboard.press('Control+p');
      await page.locator('.palette__input').fill(file);
      await page
        .locator('.palette')
        .getByText(file, { exact: true })
        .first()
        .waitFor({ state: 'visible' });
      // The first Escape empties the field, the second closes.
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');

      phase('Search returns content from the connected machine');
      await (await openFileSearch(page)).fill('PeerOnlySearchMarker');
      await page
        .locator('.search__results')
        .getByText('PeerOnlySearchMarker', { exact: true })
        .first()
        .waitFor({ state: 'visible' });

      phase('Changes opens the remote worktree diff');
      await openChangesTab(page);
      await page.getByText(file, { exact: true }).last().click();
      await page
        .locator('.monaco-editor .view-lines')
        .getByText('PeerOnlySearchMarker', { exact: true })
        .first()
        .waitFor({ state: 'visible' });
      await page
        .locator('.monaco-editor .view-lines')
        .getByText('Original peer text', { exact: true })
        .first()
        .waitFor({ state: 'visible' });

      phase('On a phone the diff is inline');
      const wide = page.viewportSize();
      const twoColumns = page.locator('.monaco-diff-editor.side-by-side');
      await twoColumns.waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('.monaco-diff-editor:not(.side-by-side)').waitFor({ state: 'attached' });
      assert.equal(await twoColumns.count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Inline view' }).count(), 0);
      await page.setViewportSize(wide);
      await twoColumns.waitFor();

      phase('History renders the commit from the connected machine');
      await openHistory(page);
      const commit = page.locator('.gh__row').filter({ hasText: 'Peer-only initial commit' });
      await commit.click();
      await page.locator('.gh__detail .commitview').getByText(file, { exact: true }).click();
      await page
        .locator('.monaco-editor .view-lines')
        .getByText('Original peer text', { exact: true })
        .first()
        .waitFor({ state: 'visible' });

      phase('keep and retry a remote review note when the Engine cannot save it');
      await openReview(page);
      const card = page.locator(`.review .rcard[data-path="${file}"]`);
      const addNote = card.locator('.rline__note[data-note-side="new"]').first();
      assert(await pollUntil(() => addNote.isEnabled(), 20000), 'Review notes did not load');
      await addNote.locator('..').hover();
      await addNote.click();
      const note = 'Check this line before merging.';
      await card.locator('.rnote-composer__field').fill(note);
      const notesPath = join(peer.work, '.conduit', 'review-notes.json');
      mkdirSync(notesPath, { recursive: true });
      const failure = page.locator('.review-save-failures');
      try {
        await page.keyboard.press('ControlOrMeta+Enter');
        await failure.getByText('Note couldn’t be saved.', { exact: true }).waitFor();
        await failure.getByText(note, { exact: true }).waitFor();
        assert(await failure.getByRole('button', { name: 'Discard', exact: true }).isVisible());
      } finally {
        rmdirSync(notesPath);
      }
      await failure.getByRole('button', { name: 'Retry', exact: true }).click();
      await failure.waitFor({ state: 'hidden' });
      assert(
        await pollUntil(
          () => existsSync(notesPath) && readFileSync(notesPath, 'utf8').includes(note),
          15000,
        ),
        'Retry did not save the same review note on the Engine',
      );
    },
    cloud,
  );
}

let code = 0;
try {
  await twoEngineDirectory('remote-workbench', workbench, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
