import assert from 'node:assert/strict';
import { finishScenario, logicalLines, phase, pollUntil } from '../../harness.mjs';
import { showMachines } from '../../helpers/dashboard.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const LATENCY_MS = 400;
// Echoes each key as a shell does, and nothing at all while it asks for a password.
const PROGRAM = String.raw`process.stdin.setRawMode(true);let line='',hidden=false;const out=s=>process.stdout.write(s);out('$ ');process.stdin.on('data',d=>{for(const c of d.toString()){if(c==='\r'){if(line==='login'){hidden=true;out('\r\nPassword: ')}else{out('\r\nGOT:'+(hidden?line.length:line)+'\r\n$ ');hidden=false}line=''}else if(c==='\x7f'){if(line){line=line.slice(0,-1);if(!hidden)out('\b \b')}}else if(c>=' '){line+=c;if(!hidden)out(c)}}})`;
const LINE_EDITOR = {
  id: 'e2e-line-editor',
  label: 'Line editor',
  command: process.execPath,
  args: ['-e', PROGRAM],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
};

let code = 0;
try {
  await twoEngines(
    'remote-typing',
    async ({ cloud, page, peer, bName, remote }) => {
      await observeTerminals(page);
      const { content } = await showMachines(page);
      const machine = content.getByRole('article', { name: bName, exact: true });
      const name = 'Typing';
      const { sessionId } = await peer.c2.call('sessions.create', {
        agentId: LINE_EDITOR.id,
        home: peer.work,
        name,
      });
      assert((await peer.c2.call('sessions.start', { sessionId })).ok);
      await machine.getByRole('button', { name, exact: true }).click();
      const id = `machine:${remote}:${sessionId}`;
      const shows = (text, ms = 15_000) =>
        pollUntil(
          async () => (await logicalLines(page, id))?.some((l) => l.includes(text)),
          ms,
          20,
        );
      assert(await shows('$'), 'The remote terminal never showed its prompt');
      const take = page.getByRole('button', { name: 'Take control', exact: true });
      if (await take.isVisible()) await take.click();
      await page.evaluate((id) => window.__terms[id].focus(), id);

      phase('the first letter proves that the program echoes');
      cloud.delayRelay(LATENCY_MS);
      await page.keyboard.type('h');
      assert(await shows('$ h'), 'The first letter never came back');

      phase('later letters show before the other computer has them');
      // Timed in the page: the test driver's own round trips are not part of what a person sees.
      await page.evaluate((id) => {
        const layer = window.__terms[id].element.querySelector('.typing-overlay');
        window.__typing = { shown: [], seen: '' };
        const pressed = () => {
          const at = performance.now();
          requestAnimationFrame(() => {
            if (!layer.hidden) window.__typing.shown.push(performance.now() - at);
          });
        };
        // xterm stops the event at its own element.
        addEventListener('keydown', pressed, { capture: true });
        new MutationObserver(() => {
          if (!layer.hidden) window.__typing.seen += layer.textContent;
        }).observe(layer, { attributes: true, childList: true });
      }, id);
      await page.keyboard.type('ello');
      const early = await logicalLines(page, id);
      const shown = await page.evaluate(
        () =>
          new Promise((resolve) => {
            requestAnimationFrame(() => resolve(window.__typing.shown));
          }),
      );
      assert.equal(shown.length, 4, 'A letter was not on screen in the frame after its key');
      assert(Math.max(...shown) < LATENCY_MS / 2, `Letters took ${shown} ms`);
      assert(!early.some((l) => l.includes('$ hello')), 'The relay was not slow enough to tell');
      assert(await shows('$ hello'), 'The other computer never echoed the text');
      const gone = () =>
        pollUntil(
          () =>
            page.evaluate(
              (id) => window.__terms[id].element.querySelector('.typing-overlay').hidden,
              id,
            ),
          5_000,
          20,
        );
      assert(await gone(), 'The drawn letters stayed after the real ones came');

      phase('a held key arrives whole, and Enter still sends the line');
      await page.keyboard.type('x'.repeat(40));
      await page.keyboard.press('Enter');
      assert(await shows(`GOT:hello${'x'.repeat(40)}`), 'Joined keys were lost or changed');

      phase('a password is never drawn');
      await page.keyboard.type('login');
      await page.keyboard.press('Enter');
      assert(await shows('Password:'));
      await gone();
      await page.evaluate(() => {
        window.__typing.seen = '';
      });
      await page.keyboard.type('zqzqzq');
      await page.keyboard.press('Enter');
      assert(await shows('GOT:6'), 'The password did not arrive');
      assert.doesNotMatch(await page.evaluate(() => window.__typing.seen), /[zq]/);
    },
    { peerAgents: [LINE_EDITOR] },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
