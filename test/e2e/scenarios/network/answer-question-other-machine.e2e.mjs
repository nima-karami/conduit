// An agent on the second computer calls request_input while nothing of it is open anywhere: this Desktop
// and the browser are alerted, reach the question in one click from the bell, and answer it.
import assert from 'node:assert/strict';
import { evaluateMain, finishScenario, openNeedsYou, phase } from '../../harness.mjs';
import { AGENT, questionElsewhere } from '../../helpers/question-elsewhere.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

const BODY = `${AGENT} on Second computer is waiting`;

let code = 0;
try {
  await questionElsewhere('answer-question-other-machine', async (fixture) => {
    const { app, page, browser, until, notified, asks, row, question } = fixture;
    const { fromBell, send, gone, answeredInHistory } = fixture;
    // The browser's own notices, recorded; it shows them only while the page is hidden.
    await browser.evaluate(() => {
      window.__notices = [];
      window.Notification = class {
        static permission = 'granted';
        static requestPermission = async () => 'granted';
        constructor(title) {
          this.title = title;
          window.__notices.push(this);
        }
        close() {}
      };
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => window.__away === true,
      });
    });
    await browser.keyboard.press('ControlOrMeta+,');
    await browser.getByRole('combobox', { name: 'Settings machine', exact: true }).click();
    await browser.getByRole('option', { name: 'This browser', exact: true }).click();
    await browser.locator('.set').filter({ hasText: 'OS notifications' }).locator('button').click();
    await browser.keyboard.press('Escape');

    phase('confirm: alerted here, one click from the bell, answered from the Desktop');
    const confirmed = await asks({ kind: 'confirm', title: 'Ship it now?', wait_s: 300 });
    await until('No notification', async () => (await notified()).includes(BODY));
    await page.getByRole('button', { name: 'Needs you, 1', exact: true }).waitFor();
    assert.equal(await page.locator('.xterm').count(), 0);
    // The system notice leads to the question too, not only to its agent.
    await evaluateMain(app, (_, body) => globalThis.__notificationClicks.get(body)(), BODY);
    await visibleBox(
      page,
      question(page).getByText('Ship it now?', { exact: true }),
      'The question after one click on the notification',
    );
    await page.locator('.xterm:visible').waitFor();
    // The header's pill is the shown agent's own.
    await page.locator('.needs-pill').first().waitFor();
    // The keyboard stays with the question; in the terminal, an answer would go to the agent.
    assert(await page.evaluate(() => !!document.activeElement?.closest('.reqtpl')));
    await page.keyboard.press('Escape');
    await question(page).waitFor({ state: 'detached' });
    let open = await fromBell(page, 'Ship it now?');
    await open.getByRole('radio', { name: /Yes/ }).check();
    await send(open);
    const yes = await confirmed();
    console.log('[phase] confirm', JSON.stringify(yes));
    assert.equal(yes.state, 'answered');
    assert.equal(yes.answer.outcome, 'approved');
    await gone(page);
    await gone(browser);
    await answeredInHistory(page, 'Ship it now?');

    phase('choose: the browser’s notice leads to the question, answered there');
    await browser.evaluate(() => {
      window.__away = true;
    });
    const chosen = await asks({
      kind: 'choose',
      title: 'Which rollout?',
      options: [{ label: 'Canary' }, { label: 'Everyone' }],
      wait_s: 300,
    });
    await browser.getByRole('button', { name: 'Needs you, 1', exact: true }).waitFor();
    await until('No browser notice', () =>
      browser.evaluate((body) => window.__notices.some((n) => n.title === body), BODY),
    );
    await browser.evaluate((body) => {
      window.__away = false;
      window.__notices.findLast((n) => n.title === body).onclick();
    }, BODY);
    await visibleBox(
      browser,
      question(browser).getByText('Which rollout?', { exact: true }),
      'The question after one click on the browser notice',
    );
    await browser.locator('.xterm:visible').waitFor();
    // The header's pill is the shown agent's own.
    await browser.locator('.needs-pill').first().waitFor();
    // The keyboard stays with the question; in the terminal, an answer would go to the agent.
    assert(await browser.evaluate(() => !!document.activeElement?.closest('.reqtpl')));
    await browser.keyboard.press('Escape');
    await question(browser).waitFor({ state: 'detached' });
    open = await fromBell(browser, 'Which rollout?');
    await open.getByRole('radio', { name: /Canary/ }).check();
    await send(open);
    const picked = await chosen();
    console.log('[phase] choose', JSON.stringify(picked));
    assert.equal(picked.state, 'answered');
    assert.deepEqual(picked.answer.values, ['Canary']);
    await gone(browser);
    await gone(page);
    await answeredInHistory(browser, 'Which rollout?');

    phase('text: typed on the Desktop, arrives as typed');
    const typed = 'Keep the ünicode line — and "quotes".';
    const asked = await asks({ kind: 'text', title: 'What goes in?', wait_s: 300 });
    open = await fromBell(page, 'What goes in?');
    await open.getByRole('textbox', { name: 'Your answer', exact: true }).click();
    await page.keyboard.type(typed);
    await send(open);
    const heard = await asked();
    console.log('[phase] text', JSON.stringify(heard));
    assert.equal(heard.state, 'answered');
    assert.equal(heard.answer.text, typed);
    await gone(page);
    await gone(browser);

    phase('review: the draft edited in the browser arrives as edited');
    const reviewed = await asks({
      kind: 'review',
      title: 'Changelog entry',
      draft: '## 1.0\n\n- Needs you',
      wait_s: 300,
    });
    await openNeedsYou(browser);
    await row(browser, 'Changelog entry').click();
    open = browser.locator('.reqtpl-tab');
    await visibleBox(browser, open.getByText('Changelog entry', { exact: true }), 'The review');
    await open.locator('textarea.reqtpl-edit').click();
    await browser.keyboard.press('ControlOrMeta+End');
    await browser.keyboard.type(' list');
    await open.locator('.reqtpl-option', { hasText: 'Approve with my edits' }).click();
    await send(open);
    const edit = await reviewed();
    console.log('[phase] review', JSON.stringify(edit));
    assert.equal(edit.state, 'answered');
    assert.match(JSON.stringify(edit.answer), /- Needs you list/);
    await gone(browser);
    await gone(page);

    phase('withdrawn while on screen elsewhere: it closes there');
    const open_ = await asks({ kind: 'confirm', title: 'Still needed?', wait_s: 0 });
    const { request_id } = await open_();
    await fromBell(page, 'Still needed?');
    await fromBell(browser, 'Still needed?');
    await (await asks({ request_id }, 'withdraw_request'))();
    for (const on of [page, browser]) {
      await gone(on);
      const send = question(on).getByRole('button', { name: 'Send', exact: true });
      await until(
        'A withdrawn question can still be answered',
        async () => (await send.count()) === 0 || (await send.isDisabled()),
      );
    }
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
