import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fixtureMkdtemp,
  openReview,
  openSession,
  phase,
  pollUntil,
  runScenario,
} from '../../harness.mjs';
import { enginePid } from '../../helpers/engine-process.mjs';
import { evaluateMain, patchMain } from '../../main-process-patch.mjs';

await runScenario(
  'review-save-engine-restart',
  async ({ app, page, userDataDir, log }) => {
    // Left to the harness: the session's shell holds the folder until the Engine stops.
    const repo = fixtureMkdtemp('conduit-review-save-');
    const child = join(repo, 'child');
    const relative = 'child/review.ts';
    const notes = join(repo, '.conduit', 'review-notes.json');
    const marks = join(userDataDir, 'review-marks.json');
    const text = 'Keep this note through the restart';
    const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    const contains = (file, needle) =>
      existsSync(file) && readFileSync(file, 'utf8').includes(needle);
    await patchMain(app, ({ ipcMain }) => {
      globalThis.__reviewWrites = [];
      ipcMain.on('to-host', (_event, message) => {
        if (message.type === 'review:setMark' || message.type === 'review:setNotes') {
          globalThis.__reviewWrites.push({
            type: message.type,
            requestId: message.requestId,
            at: Date.now(),
          });
        }
      });
    });
    await page.evaluate(() => {
      window.__reviewResults = [];
      window.agentDeck.subscribe((message) => {
        if (message.type === 'review:writeResult')
          window.__reviewResults.push({ ...message, at: Date.now() });
        if (message.type === 'review:marks' || message.type === 'review:notes')
          window.__reviewResults.push({
            type: message.type,
            writeResults: message.writeResults,
            at: Date.now(),
          });
        if (message.type === 'server:state')
          window.__reviewResults.push({
            type: message.type,
            state: message.state.state,
            at: Date.now(),
          });
      });
    });
    mkdirSync(child);
    git('init', '-q');
    writeFileSync(join(repo, relative), 'export const value = 1;\n');
    git('add', relative);
    git(
      '-c',
      'user.email=e2e@conduit.test',
      '-c',
      'user.name=E2E',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'base',
    );
    writeFileSync(join(repo, relative), 'export const value = 2;\n');

    phase('open Review from a session in the repository’s child folder');
    await openSession(page, { path: child });
    await openReview(page);
    const card = page.locator(`.review .rcard[data-path="${relative}"]`);
    const mark = card.locator('.rcard__reviewed');
    const plus = card.locator('.rline__note[data-note-side="new"][data-note-line="1"]').first();
    assert(
      await pollUntil(() => plus.isEnabled(), 20_000),
      'Notes never loaded for the enclosing repo',
    );
    assert(await pollUntil(() => mark.isEnabled(), 20_000), 'Review marks never loaded');
    await plus.locator('..').hover();
    await plus.click();
    await card.locator('.rnote-composer__field').fill(text);

    phase('save the note and mark while the Engine is unavailable');
    const pid = process.platform === 'win32' ? null : await enginePid(userDataDir);
    if (pid !== null) process.kill(pid, 'SIGSTOP');
    try {
      await page.keyboard.press('ControlOrMeta+Enter');
      await card.getByText(text, { exact: true }).waitFor();
      await mark.click();
      assert.equal(await mark.getAttribute('aria-pressed'), 'true');
      if (pid !== null) {
        assert(!contains(notes, text), 'The stopped Engine unexpectedly saved the note');
        assert(!contains(marks, relative), 'The stopped Engine unexpectedly saved the mark');
        process.kill(pid, 'SIGKILL');
      }
    } catch (error) {
      if (pid !== null) process.kill(pid, 'SIGCONT');
      throw error;
    }

    phase('the parent repository note and local mark reach disk');
    const saved = await pollUntil(() => contains(notes, text) && contains(marks, relative), 40_000);
    if (!saved) {
      const writes = await evaluateMain(app, () => globalThis.__reviewWrites);
      const replies = await page.evaluate(() => window.__reviewResults);
      log(
        JSON.stringify({
          noteSaved: contains(notes, text),
          markSaved: contains(marks, relative),
          writes,
          replies,
        }),
      );
    }
    assert(saved, 'The Engine did not save both review changes');
    const sent = await evaluateMain(app, () => globalThis.__reviewWrites);
    const noteRequest = sent.find(({ type }) => type === 'review:setNotes')?.requestId;
    const markRequest = sent.find(({ type }) => type === 'review:setMark')?.requestId;
    assert(noteRequest && markRequest, 'Desktop did not use acknowledged review writes');
    assert(
      await pollUntil(
        () =>
          page.evaluate(
            (ids) =>
              ids.every((id) =>
                window.__reviewResults.some(
                  (msg) =>
                    msg.type === 'review:writeResult' &&
                    msg.requestId === id &&
                    msg.status === 'saved',
                ),
              ),
            [noteRequest, markRequest],
          ),
        5_000,
      ),
      'The restarted Engine did not acknowledge both original requests',
    );
    await card.getByText(text, { exact: true }).waitFor();
    assert.equal(await mark.getAttribute('aria-pressed'), 'true');
  },
  { openFolder: false },
);
