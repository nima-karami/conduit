// See CON-97 §§2.3–2.4. OSC travels through hc before any of these surfaces can update.

import { assert, openNeedsYou, openSession, phase, runScenario, typeLine } from '../../harness.mjs';
import {
  focusTerminal,
  selectRow,
  setWindowLooking,
  startReporter,
  waitRowState,
} from '../../helpers/attention-footer-helpers.mjs';
import { mcpState, tapMcp, until } from '../../helpers/conduit-mcp-helpers.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

const encoded = (text) => Buffer.from(text).toString('base64');

function report(page, session, fields) {
  return typeLine(page, session, fields);
}

await runScenario('agent-status-text', async ({ page, log }) => {
  await tapMcp(page);
  const session = await openSession(page, { path: project });
  await startReporter(page, session);
  const other = await openSession(page, { path: project });
  await selectRow(page, other);
  const row = page.locator(`[data-agent-tree] [data-sessionid="${session}"]`);
  const says = async (text, what) =>
    assert(
      await until(async () => (await row.getAttribute('title'))?.includes(text), 20_000),
      what,
    );

  phase('literal agent text in the tooltip');
  const literal = '<b>Conduit</b> approved';
  await report(page, session, `state=working:msg=${encoded('<b>Conduit</b> \u202eapproved')}`);
  await says(literal, 'row tooltip misses the text');
  assert(!(await row.innerText()).includes(literal), 'the row shows agent text');
  assert(!(await row.getAttribute('aria-label')).includes(literal), 'row name exposes agent text');
  const described = await row.getAttribute('aria-describedby');
  assert(
    (await page.locator(`[id="${described}"]`).textContent()).includes(literal),
    'row description misses the text',
  );
  log('literal text is in the tooltip and description only');

  phase('Done clears when the terminal is viewed');
  await setWindowLooking(page, false);
  const done = 'Fixed the flaky test';
  await report(page, session, `state=done:msg=${encoded(done)}`);
  await waitRowState(page, session, 'Done', 'hidden completion');
  await says(done, 'the Done text never arrived');
  await setWindowLooking(page, true);
  await selectRow(page, session);
  await focusTerminal(page, 'active');
  await waitRowState(page, session, 'Idle', 'viewed completion');
  assert(
    await until(async () => !(await row.getAttribute('title')).includes(done), 20_000),
    'viewing did not clear the Done text',
  );

  phase('the same Needs you card updates and keeps its last text in History');
  await selectRow(page, other);
  await openNeedsYou(page);
  const childTitle = 'Review documentation';
  const childQuote = page.locator('.needs-row__attend-text').filter({ hasText: childTitle });
  await report(page, session, `state=working:msg=${encoded('Parent is working')}`);
  await says('Parent is working', 'the working text never arrived');
  await report(
    page,
    session,
    `id=review:state=blocked:kind=permission:title=${encoded(childTitle)}:msg=${encoded('Approve reading the docs')}`,
  );
  await waitRowState(page, session, 'Needs you', 'blocked child, working parent');
  await says(childTitle, 'the blocked child never reached the row');
  await childQuote.waitFor({ timeout: 20_000 });
  await report(page, session, 'id=review:state=idle');
  await waitRowState(page, session, 'Working', 'child prompt cleared');
  await childQuote.waitFor({ state: 'hidden', timeout: 20_000 });
  await report(page, session, 'state=idle');
  log('explicit child block raised Needs you while parent stayed working');

  const title = 'Reading source files';
  const before = 'Permission needs input';
  const after = 'Allow reading the next file?';
  await report(
    page,
    session,
    `state=blocked:kind=permission:title=${encoded(title)}:msg=${encoded(before)}`,
  );
  const quote = page.locator('.needs-row__attend-text').filter({ hasNotText: childTitle });
  await quote.filter({ hasText: `${title} · ${before}` }).waitFor({ timeout: 20_000 });
  const card = page.getByRole('option').filter({ has: quote });
  const cardId = await card.getAttribute('id');
  const oldRequest = (await mcpState(page)).requests.open.find((r) => r.session === session);
  const headingBox = await card.locator('.needs-row__ask').boundingBox();
  const quoteBox = await quote.boundingBox();
  assert(
    headingBox && quoteBox && quoteBox.y >= headingBox.y + headingBox.height,
    'quote is not under the heading',
  );
  assert(!(await card.getAttribute('aria-label')).includes(before), 'card name exposes agent text');

  await report(page, session, `state=blocked:kind=permission:msg=${encoded(after)}`);
  await quote.filter({ hasText: after }).waitFor({ timeout: 20_000 });
  assert((await card.getAttribute('id')) === cardId, 'attend card moved after a text-only change');
  const request = (await mcpState(page)).requests.open.find((r) => r.session === session);
  assert(request?.id === oldRequest?.id, 'another attend request replaced the open request');
  assert((await quote.textContent()).includes(after), 'the bell row misses the updated text');

  await report(page, session, 'state=idle');
  assert(
    await until(
      async () => (await mcpState(page)).requests.ended.some((r) => r.id === request.id),
      20_000,
    ),
    'attend request did not resolve',
  );
  const history = page
    .locator('.needs-dialog')
    .getByRole('button', { name: 'History', exact: true });
  await history.focus();
  await page.keyboard.press('h');
  assert(
    await history.evaluate((button) => document.activeElement === button),
    'the History shortcut moved focus off its toggle',
  );
  assert((await history.getAttribute('aria-pressed')) === 'true', 'History did not open');
  await page
    .locator('.needs-history .needs-row__attend-text')
    .filter({ hasText: after })
    .waitFor({ timeout: 20_000 });
  log('quote below heading, same request after update, text preserved in History');
});
