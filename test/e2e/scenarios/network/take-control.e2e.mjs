/**
 * Sam, in a browser, asks for control of a terminal at the owner's computer, gets it, and loses it
 * to one press there.
 */
import assert from 'node:assert/strict';
import { finishScenario, phase } from '../../harness.mjs';
import {
  bar,
  click,
  onTop,
  picture,
  question,
  take,
  takeControl,
} from '../../helpers/take-control.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

let code = 0;
try {
  await takeControl('take-control', async ({ owner, sam, arrives, goesNowhere }) => {
    await goesNowhere(sam, owner, 's-early');

    phase('Sam asks, and the question appears at the machine itself');
    const screen = () => visibleBox(owner, owner.locator('.xterm:visible'), 'Terminal');
    const before = await screen();
    await click(sam, take(sam), 'Take control');
    const cancel = bar(sam).getByRole('button', { name: 'Cancel the request', exact: true });
    await onTop(sam, cancel, 'Cancel the request');
    const asked = await onTop(owner, question(owner), 'Sam wants control');
    assert.deepEqual(await screen(), before, 'The question resized the terminal of who is typing');
    const row = await visibleBox(owner, bar(owner), 'Agent bar');
    assert(asked.y >= row.y && asked.y + asked.height <= before.y, 'The question left the bar');
    await click(owner, question(owner).getByRole('button', { name: 'Allow' }), 'Allow');
    await question(owner).waitFor({ state: 'detached' });
    await onTop(owner, picture(owner, 'Sam'), 'The picture of Sam');
    await take(sam).waitFor({ state: 'detached' });
    await arrives(sam, 's1');

    phase('a key at the machine points at the button, and one press takes control back');
    await goesNowhere(owner, sam, 'o-early');
    await click(owner, take(owner), 'Take control for the owner');
    await picture(owner, 'Sam').waitFor({ state: 'detached' });
    await arrives(owner, 'o2');
    await onTop(sam, picture(sam, 'Owner'), 'The picture of the owner again');
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
