/**
 * What ends a request or control without a press at the owner's computer: expiry, taking the
 * request back, releasing, and lowering Sam to View.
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

let code = 0;
try {
  await takeControl(
    'take-control-lapse',
    async ({ owner, sam, share, arrives, typeIn, printed, goesNowhere }) => {
      const cancel = bar(sam).getByRole('button', { name: 'Cancel the request', exact: true });

      phase('an unanswered request expires and leaves the owner in control');
      await sam.bringToFront();
      await take(sam).press('Enter');
      await onTop(owner, question(owner), 'The unanswered question');
      await question(owner).waitFor({ state: 'detached', timeout: 35000 });
      await cancel.waitFor({ state: 'detached' });
      await onTop(sam, picture(sam, 'Owner'), 'The owner still has control');
      await goesNowhere(sam, owner, 's-expired');

      phase('Sam takes a request back, with the keyboard');
      await sam.bringToFront();
      await take(sam).press('Enter');
      await onTop(owner, question(owner), 'The second question');
      await cancel.press('Enter');
      await question(owner).waitFor({ state: 'detached', timeout: 5000 });
      await onTop(sam, take(sam), 'Take control after the cancel');

      phase('the owner releases it in the session menu, and Sam has it at once');
      await owner.bringToFront();
      await click(
        owner,
        bar(owner).getByRole('button', { name: /^Session menu for/ }),
        'Session menu',
      );
      await click(
        owner,
        owner.getByRole('menuitem', { name: 'Release control', exact: true }),
        'Release control',
      );
      await picture(sam, 'Owner').waitFor({ state: 'detached' });
      await click(sam, take(sam), 'Take control while nobody has it');
      await onTop(owner, picture(owner, 'Sam'), 'The picture of Sam again');
      assert.equal(await question(owner).count(), 0);
      await arrives(sam, 's2');

      phase('with View, Sam loses control at once, and the owner types without a press');
      await share('view');
      await picture(owner, 'Sam').waitFor({ state: 'detached', timeout: 30000 });
      await arrives(owner, 'o3');
      assert.equal(await take(sam).count(), 0);
      await sam.bringToFront();
      const screen = sam.locator('.xterm:visible');
      if (await screen.count()) await typeIn(sam, 's-late');
      await arrives(owner, 'o4');
      assert(!(await printed('s-late')), 'Sam typed with View');
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
