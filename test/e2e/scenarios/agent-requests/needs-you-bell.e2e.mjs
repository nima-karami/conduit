/**
 * The bell in the app bar and its list, with a real mouse and keyboard (network core §8, plan S1.2):
 * a request raises the count and opens nothing; the list opens under the bell and on top, takes the
 * keyboard, and gives it back to the bell on Escape; opening a request closes the list.
 *
 * Over Dashboard: tools/storybook/checks/signed-in-app.mjs.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  evaluateMain,
  getSpyCalls,
  phase,
  pollUntil,
  runScenario,
  setWindowFocus,
  spyMain,
} from '../../harness.mjs';
import {
  callTool,
  fakeAgentProfile,
  openFake,
  tapMcp,
} from '../../helpers/conduit-mcp-helpers.mjs';

const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
const onTop = (locator) =>
  locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return (
      box.width > 0 &&
      box.left >= 0 &&
      box.right <= window.innerWidth &&
      box.bottom <= window.innerHeight &&
      el.contains(at)
    );
  });

await runScenario(
  'needs-you-bell',
  async ({ app, page }) => {
    await tapMcp(page);
    const agent = await openFake(page, mkdtempSync(join(tmpdir(), 'needs-you-bell-')));
    const bar = page.locator('.topbar');
    const list = page.getByRole('dialog', { name: 'Needs you' });
    const picked = () =>
      list
        .getByRole('listbox')
        .evaluate(
          (el) => document.getElementById(el.getAttribute('aria-activedescendant'))?.textContent,
        );
    const ask = (title) =>
      callTool(page, agent.sessionId, 'request_input', {
        kind: 'choose',
        title,
        options: [{ label: 'Yes' }, { label: 'No' }],
        wait_s: 0,
      });

    phase('a click on the system notice shows the question');
    await spyMain(app, [{ api: 'Notification' }]);
    await setWindowFocus(app, false);
    await ask('Noticed?');
    const notice = () =>
      getSpyCalls(app).then((calls) => calls.find((call) => call.api === 'Notification'));
    assert(await pollUntil(notice, 15_000), 'no system notice');
    await evaluateMain(
      app,
      (_, body) => globalThis.__notificationClicks.get(body)(),
      (await notice()).args[0].body,
    );
    const asked = page.locator('.reqtpl-popup');
    await asked.getByText('Noticed?').first().waitFor();
    await setWindowFocus(app, true);
    await asked.getByRole('radio', { name: /Yes/ }).check();
    const send = asked.getByRole('button', { name: 'Send', exact: true });
    await send.click();
    await asked.waitFor({ state: 'detached' });

    phase('a request raises the count and opens nothing');
    await bar.getByRole('button', { name: 'Needs you', exact: true }).waitFor();
    await ask('First question?');
    await ask('Second question?');
    const bell = bar.getByRole('button', { name: 'Needs you, 2', exact: true });
    await bell.waitFor({ timeout: 15_000 });
    assert((await bell.textContent()) === '2', 'the bell carries the count');
    assert((await list.count()) === 0, 'the list never opens by itself');

    phase('the mouse opens it under the bell');
    await bell.click();
    await list.waitFor();
    assert(await onTop(list), 'the list is on top');
    const [box, at] = [await list.boundingBox(), await bell.boundingBox()];
    assert(
      box.y >= at.y + at.height - 1 &&
        box.y < at.y + at.height + 16 &&
        box.x <= at.x + at.width &&
        box.x + box.width >= at.x,
      `the list is under the bell: ${JSON.stringify({ box, at })}`,
    );
    await bell.click();
    await list.waitFor({ state: 'detached' });

    phase('the keyboard walks it and opens a request');
    await bell.focus();
    await page.keyboard.press('Enter');
    await list.waitFor();
    assert(await focused(list.getByRole('listbox')), 'the list takes the keyboard');
    const first = await picked();
    await page.keyboard.press('ArrowDown');
    const second = await picked();
    assert(first && second && first !== second, `an arrow moves the choice: ${first} → ${second}`);
    const title = ['First question?', 'Second question?'].find((one) => second.includes(one));
    await page.keyboard.press('Enter');
    const popup = page.locator('.reqtpl-popup');
    await popup.getByText(title).first().waitFor();
    assert(await onTop(popup), 'the request is on top');
    assert((await list.count()) === 0, 'opening a request closes the list');
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'detached' });

    phase('Escape goes back to the bell, a click elsewhere closes');
    await bell.focus();
    await page.keyboard.press('Space');
    await list.waitFor();
    const history = list.getByRole('button', { name: 'History', exact: true });
    await history.focus();
    await page.keyboard.press('h');
    assert(await focused(history), 'the History shortcut keeps focus on its toggle');
    assert((await history.getAttribute('aria-pressed')) === 'true', 'the shortcut shows History');
    assert(
      await list.getByRole('listbox').isVisible(),
      'open requests stay in view beside History',
    );
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'detached' });
    assert(await focused(bell), 'Escape returns to the bell');
    await page.keyboard.press('ControlOrMeta+Shift+Y');
    await list.waitFor();
    await page.locator('.centerpane').click();
    await list.waitFor({ state: 'detached' });
  },
  { userDataDir: fakeAgentProfile('needs-you-bell') },
);
