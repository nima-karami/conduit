/**
 * TimedMessageDialog (`.tmdlg`) UI polish (spec 2026-08-28-timed-messages §2 "The dialog").
 *
 * No existing scenario ever opened the dialog itself — timed-messages.e2e.mjs arms
 * schedules by posting `timer:set` directly and only reads the schedule on the session bar. That gap is why the dialog shipped with `max-height: 82vh;
 * overflow-y: auto;` on `.tmdlg`: switching the "When" trigger (In / At / Every) changes
 * the composer's height, and past a point the whole card started scrolling — one
 * container, several silently different heights depending which trigger was selected.
 *
 * `.tmdlg`'s content is provably bounded (composer + at most MAX_PER_SESSION = 3
 * schedule rows, packages/workspace/messages/timed-messages.ts) so the fix removed the scroll/max-height
 * entirely. This scenario is the regression guard: open the real dialog, through every
 * trigger tab, and prove it never needs to scroll in either axis.
 *
 * The message field is a multi-line <textarea> (spec 2026-11-13-scheduler-auto-resume §6): Enter adds
 * a line, only Ctrl/Cmd+Enter arms, a count `n / 16,000` sits under it and turns to the error
 * style over the limit, where Arm is disabled. The last stage drives exactly that.
 *
 * Windows only, real app — see CLAUDE.md (run alone on a quiet machine).
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, openSession, pollUntil, runScenario } from '../../harness.mjs';

const TRIGGERS = ['In', 'At', 'Every'];

/** No scroll in either axis, in the CURRENT theme/trigger — the direct regression check. */
async function assertNoScroll(page, label) {
  const box = await page.evaluate(() => {
    const el = document.querySelector('.tmdlg');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      overflowY: cs.overflowY,
      overflowX: cs.overflowX,
    };
  });
  assert(box, `.tmdlg must be present to check "${label}"`);
  assert(
    box.overflowY !== 'auto' && box.overflowY !== 'scroll',
    `${label}: .tmdlg must not be a vertical scroll container, got overflow-y: ${box.overflowY}`,
  );
  assert(
    box.overflowX !== 'auto' && box.overflowX !== 'scroll',
    `${label}: .tmdlg must not be a horizontal scroll container, got overflow-x: ${box.overflowX}`,
  );
  // A 2px tolerance absorbs sub-pixel rounding between scrollHeight/clientHeight (real on
  // fractional layouts, harmless) without masking an actual overflowing row (tens of px).
  assert(
    box.scrollHeight <= box.clientHeight + 2,
    `${label}: .tmdlg content overflows vertically (scrollHeight ${box.scrollHeight} > clientHeight ${box.clientHeight}) — the container would need to scroll`,
  );
  assert(
    box.scrollWidth <= box.clientWidth + 2,
    `${label}: .tmdlg content overflows horizontally (scrollWidth ${box.scrollWidth} > clientWidth ${box.clientWidth}) — the container would need to scroll`,
  );
}

async function openTriggerTab(page, label) {
  await page.locator('.tmdlg__trigger').getByRole('radio', { name: label }).click();
}

async function openDialogViaSessionBar(page) {
  await page.locator('.session-bar__schedule:visible').first().click();
  await page.getByRole('menuitem', { name: 'Timed messages…', exact: true }).click();
  await page.locator('.tmdlg').first().waitFor({ state: 'visible', timeout: 10000 });
}

/** The message field's count line, when it shows one: among what aria-describedby names. */
const countText = (page) =>
  page.evaluate(() => {
    const field = document.querySelector('.tmdlg__input');
    const el = (field?.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id))
      .find((node) => node?.textContent?.includes(' / '));
    return el
      ? { text: el.textContent?.trim(), error: el.classList.contains('tmdlg__hint--error') }
      : null;
  });

/** The textarea: a line break on Enter (never an arm), the count, the over-limit state, Ctrl+Enter. */
async function assertMessageField(page, sid) {
  await openDialogViaSessionBar(page);
  const field = page.locator('.tmdlg__input');
  assert(
    (await field.evaluate((el) => el.tagName)) === 'TEXTAREA',
    'the message field must be a <textarea>',
  );

  await field.fill('first line');
  await field.press('Enter');
  await field.pressSequentially('second line');
  assert(
    (await field.inputValue()) === 'first line\nsecond line',
    `Enter must add a line break, got ${JSON.stringify(await field.inputValue())}`,
  );
  assert(
    await page.locator('.tmdlg').first().isVisible(),
    'a bare Enter in the message field must not arm and close the dialog',
  );
  const count = await countText(page);
  assert(count === null, `a short message shows no count, got ${JSON.stringify(count)}`);

  await field.fill('x'.repeat(16_001));
  const over = await countText(page);
  assert(
    over?.text === '16,001 / 16,000' && over.error,
    `an over-limit count must read 16,001 / 16,000 in the error style, got ${JSON.stringify(over)}`,
  );
  assert(
    await page.locator('.tmdlg button', { hasText: /^Schedule$/ }).isDisabled(),
    'Schedule must be disabled over the limit',
  );
  await field.press('Control+Enter');
  assert(
    await page.locator('.tmdlg').first().isVisible(),
    'Ctrl+Enter over the limit must not arm',
  );

  await field.fill('first line\nsecond line');
  await field.press('Control+Enter');
  await page.locator('.tmdlg').first().waitFor({ state: 'hidden', timeout: 5000 });
  const armed = await pollUntil(
    () =>
      page.evaluate(
        ([id, message]) =>
          (window.__timers?.schedules ?? []).some(
            (t) => t.sessionId === id && t.message === message,
          ),
        [sid, 'first line\nsecond line'],
      ),
    10_000,
  );
  assert(armed, 'Ctrl+Enter did not arm the two-line message');
}

async function closeDialog(page) {
  await page.keyboard.press('Escape');
  await page.locator('.tmdlg').first().waitFor({ state: 'hidden', timeout: 5000 });
}

runScenario('timed-message-dialog-ui', async ({ page, log }) => {
  const workDir = mkdtempSync(join(tmpdir(), 'conduit-tmdlg-ui-'));
  const sid = await openSession(page, { path: workDir.replace(/\\/g, '/') });
  log('session running:', sid);

  await page.evaluate(() => {
    window.__timers = null;
    window.agentDeck.subscribe((m) => {
      if (m.type === 'timer:state') window.__timers = m;
    });
    window.agentDeck.post({ type: 'ready' });
  });

  // Arm ONCE — MAX_PER_SESSION is 3, and this scenario opens/closes the dialog repeatedly
  // (once per theme) rather than re-arming, which would exhaust the cap.
  await page.evaluate(
    (id) =>
      window.agentDeck.post({
        type: 'timer:set',
        schedule: {
          sessionId: id,
          message: 'conduit-dialog-ui-check',
          trigger: { kind: 'in', delayMs: 30 * 60_000 },
        },
      }),
    sid,
  );
  await page
    .locator('.session-bar__schedule[data-mode="armed"]')
    .first()
    .waitFor({ state: 'visible', timeout: 10000 });
  log('armed ✓');

  await openDialogViaSessionBar(page);
  for (const trigger of TRIGGERS) {
    await openTriggerTab(page, trigger);
    await assertNoScroll(page, `When=${trigger}`);
  }
  log('no scroll in any direction across all three triggers ✓');
  await closeDialog(page);

  await assertMessageField(page, sid);
  log('message field: textarea, Enter adds a line, count, over-limit, Ctrl+Enter arms ✓');
});
