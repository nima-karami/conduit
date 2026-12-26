/** What the two take-control scenarios share: Sam in a browser at an agent on the owner's computer. */
import assert from 'node:assert/strict';
import { fixtureMkdtemp, logicalLines, openSession, phase, pollUntil } from '../harness.mjs';
import { observeTerminals, withSharedMachine } from './people.mjs';
import { visibleBox } from './visible-box.mjs';
import { webAccount, webCloud } from './web-account.mjs';

const soon = 15000;

/** Visible, inside the window, and what a mouse would hit there. */
export async function onTop(page, locator, name) {
  const box = await visibleBox(page, locator, name);
  const hit = await locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
  assert(hit, `${name} is covered`);
  return box;
}
export const bar = (page) => page.locator('.session-bar:visible');
export const take = (page) => bar(page).getByRole('button', { name: 'Take control', exact: true });
export const picture = (page, name) => bar(page).getByRole('img', { name, exact: true });
export const question = (page) =>
  page.getByRole('group', { name: 'Sam wants control', exact: true });
export const click = async (page, locator, name) => {
  // Some of the bar's controls are drawn, and take clicks, once the pointer is over the bar.
  const at = await visibleBox(page, locator, name);
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  const box = await onTop(page, locator, name);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};

/**
 * Runs `steps` once Sam has the agent open and the owner, at the machine itself, has control.
 */
export function takeControl(label, steps) {
  const control = async ({ page: owner, guest, cloud, owner: { network }, local, directory }) => {
    await observeTerminals(owner);
    const session = await openSession(owner, { path: fixtureMkdtemp('take-control-') });
    const share = (level) =>
      owner.evaluate(
        async (body) => {
          const answer = await window.agentDeck.network.invoke({
            op: 'cloud',
            route: 'PUT grants',
            request: { body },
          });
          if (!answer.ok) throw Error(answer.error);
        },
        {
          network,
          to: guest.person.id,
          level,
          agentsToo: false,
          on: { kind: 'machine', id: local },
        },
      );
    await share('control');
    const machine = (await directory()).machines.find((m) => m.id === local).name;

    /** Real keys, in whichever window is in front. */
    const typeIn = async (page, text) => {
      await page.bringToFront();
      await page.locator('.xterm:visible').click();
      await page.keyboard.type(`echo ${text}`);
      await page.keyboard.press('Enter');
    };
    const printed = async (text) =>
      (await logicalLines(owner, session))?.some((line) => line.trim() === text) ?? false;
    const arrives = async (page, text) => {
      await typeIn(page, text);
      assert(await pollUntil(() => printed(text), soon), `The agent never got ${text}`);
    };

    await webAccount(
      `${label}-guest`,
      async ({ page: sam, login }) => {
        await login();
        /** Nothing reaches the agent, and the bar points at the button. Something later does arrive. */
        const goesNowhere = async (page, other, text) => {
          await typeIn(page, text);
          await take(page).and(page.locator('[data-pointed]')).waitFor({ timeout: 3000 });
          await arrives(other, `ok-${text}`);
          assert(!(await printed(text)), `${text} was typed without control`);
          const lines = await logicalLines(owner, session);
          assert(!lines.some((line) => line.includes(`echo ${text}`)), `${text} reached the agent`);
        };

        phase('the owner types at the machine itself, and Sam opens the agent in a browser');
        await owner.getByRole('button', { name: 'Editor', exact: true }).click();
        await arrives(owner, 'o1');
        await sam
          .getByRole('navigation', { name: 'Dashboard' })
          .getByRole('button', { name: /^Machines\b/ })
          .click();
        const title = (await guest.directory()).sessions.find((s) => s.session === session).title;
        await sam
          .getByRole('article', { name: machine, exact: true })
          .getByRole('button', { name: title, exact: true })
          .click();
        await onTop(sam, take(sam), 'Take control for Sam');
        await onTop(sam, picture(sam, 'Owner'), 'The picture of the owner');
        await steps({ owner, sam, share, arrives, typeIn, printed, goesNowhere });
      },
      cloud,
      'Sam',
    );
  };
  return withSharedMachine(label, control, { createCloud: webCloud });
}
