// See CON-97 §§2.3–2.4. OSC travels through hc before any of these surfaces can update.
import {
  focusTerminal,
  selectRow,
  setWindowLooking,
  waitRowState,
} from './attention-footer-helpers.mjs';
import { mcpState, tapMcp, until } from './conduit-mcp-helpers.mjs';
import {
  assert,
  openSession,
  phase,
  REPO,
  runScenario,
  showRightView,
  typeLine,
} from './harness.mjs';

const encoded = (text) => Buffer.from(text).toString('base64');

function report(page, session, fields) {
  const payload = Buffer.from(`\x1b]7501;${fields}\x07`).toString('hex');
  return typeLine(page, session, `node -e "process.stdout.write(Buffer.from('${payload}','hex'))"`);
}

await runScenario('agent-status-text', async ({ page, log }) => {
  await tapMcp(page);
  const session = await openSession(page, { path: REPO });
  const other = await openSession(page, { path: REPO });
  await selectRow(page, other);
  const row = page.locator(`[data-agent-tree] [data-sessionid="${session}"]`);
  const suffix = row.locator('.session__status-text');
  const name = row.locator('.session__name');

  phase('literal agent text beside the name');
  const literal = '<b>Conduit</b> approved';
  await report(page, session, `state=working:msg=${encoded('<b>Conduit</b> \u202eapproved')}`);
  await suffix.filter({ hasText: literal }).waitFor({ timeout: 20_000 });
  await row.hover();
  const nameBox = await name.boundingBox();
  const suffixBox = await suffix.boundingBox();
  assert(
    nameBox && suffixBox && suffixBox.x >= nameBox.x + nameBox.width - 1,
    'suffix overlaps the name',
  );
  assert(Math.abs(suffixBox.y - nameBox.y) < 2, 'suffix wraps to a second line');
  assert((await suffix.locator('b').count()) === 0, 'agent text rendered as markup');
  assert(!(await row.getAttribute('aria-label')).includes(literal), 'row name exposes agent text');
  assert((await row.getAttribute('title')).includes(literal), 'row tooltip misses the text');
  log('literal text follows name on the same line');

  phase('Done clears when the terminal is viewed');
  const done = 'Fixed the flaky test';
  await report(page, session, `state=done:msg=${encoded(done)}`);
  await waitRowState(page, session, 'Done', 'hidden completion');
  await suffix.filter({ hasText: done }).waitFor({ timeout: 20_000 });
  await setWindowLooking(page, true);
  await selectRow(page, session);
  await focusTerminal(page, 'active');
  await waitRowState(page, session, 'Idle', 'viewed completion');
  await suffix.waitFor({ state: 'hidden' });

  phase('the same Needs you card updates and keeps its last text in History');
  await selectRow(page, other);
  await showRightView(page, 'needs');
  const childTitle = 'Review documentation';
  const childQuote = page.locator('.needs-row__attend-text').filter({ hasText: childTitle });
  await report(page, session, `state=working:msg=${encoded('Parent is working')}`);
  await suffix.filter({ hasText: 'Parent is working' }).waitFor({ timeout: 20_000 });
  await report(
    page,
    session,
    `id=review:state=blocked:kind=permission:title=${encoded(childTitle)}:msg=${encoded('Approve reading the docs')}`,
  );
  await waitRowState(page, session, 'Needs you', 'blocked child, working parent');
  await suffix.filter({ hasText: childTitle }).waitFor({ timeout: 20_000 });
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
  const footer = page.locator('[data-status-item="attention"]');
  await footer.hover();
  assert(
    (await footer.getAttribute('title')).includes(after),
    'footer tooltip misses the updated text',
  );

  await report(page, session, 'state=idle');
  assert(
    await until(
      async () => (await mcpState(page)).requests.ended.some((r) => r.id === request.id),
      20_000,
    ),
    'attend request did not resolve',
  );
  await page.getByRole('button', { name: /^Open ·/ }).focus();
  await page.keyboard.press('Tab');
  const history = page.getByRole('button', { name: 'History', exact: true });
  assert(
    await history.evaluate((button) => document.activeElement === button),
    'Tab did not reach History',
  );
  await page.keyboard.press('Enter');
  await quote.filter({ hasText: after }).waitFor({ timeout: 20_000 });
  log('quote below heading, same request after update, text preserved in History');
});
