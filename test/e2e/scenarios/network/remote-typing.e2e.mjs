import assert from 'node:assert/strict';
import { finishScenario, logicalLines, phase, pollUntil } from '../../harness.mjs';
import { openAgentOnMachine, showMachines } from '../../helpers/dashboard.mjs';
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

// Draws an input box like an agent's again and again, each time in two pieces, and takes a key only after `late` ms.
const AGENT = String.raw`process.stdin.setRawMode(true);const late=Number(process.argv[1]);let line='',n=0,hung=false;const out=s=>process.stdout.write(s);function draw(){const rule='─'.repeat(process.stdout.columns);const rows=['step '+n++,'',rule,'❯ '+line,rule].map(s=>s+'\x1b[K');out('\x1b[?2026h\x1b[H'+rows.slice(0,3).join('\r\n'));setTimeout(()=>out('\r\n'+rows.slice(3).join('\r\n')+'\x1b[J\x1b[4;'+(3+line.length)+'H\x1b[?2026l'),6)}setInterval(()=>{if(!hung)draw()},40);function take(c){if(c!=='\r'){line+=c;return}if(line==='hang'){hung=true;setTimeout(()=>out('\x1b[?2026h\x1b[H\x1b[2JAllow this? '),50)}line=''}process.stdin.on('data',d=>{for(const c of d.toString())setTimeout(take,late,c)})`;
const agent = (id, late) => ({
  ...LINE_EDITOR,
  id,
  label: id,
  args: ['-e', AGENT, String(late)],
});
const BUSY = agent('e2e-busy-agent', 0);
const LATE = agent('e2e-late-agent', 1000);

/** Keeps what each frame shows on the input line: the picture xterm drew last, with the letters over it. */
function watchLine(id) {
  const term = window.__terms[id];
  const layer = term.element.querySelector('.typing-overlay');
  const screen = term.element.querySelector('.xterm-screen');
  const seen = [];
  window.__line = { seen, picture: '' };
  let rows = [];
  term.onRender(() => {
    const { active } = term.buffer;
    rows = Array.from({ length: term.rows }, (_, y) =>
      active.getLine(active.viewportY + y).translateToString(),
    );
    window.__line.picture = rows.join('\n');
  });
  const port = new MessageChannel();
  // After the frame's own callbacks, xterm's among them.
  port.port1.onmessage = () => {
    const y = rows.findIndex((row) => row.startsWith('❯'));
    let text = rows[y] ?? '';
    if (!layer.hidden) {
      const top = Math.round(
        Number.parseFloat(layer.style.top) / (screen.clientHeight / term.rows),
      );
      const left = Math.round(
        Number.parseFloat(layer.style.left) / (screen.clientWidth / term.cols),
      );
      const over = layer.textContent;
      if (top === y) text = text.slice(0, left) + over + text.slice(left + over.length);
      else text = `letters on row ${top}`;
    }
    const shown = { text: text.slice(2).trimEnd(), drawn: !layer.hidden };
    if (JSON.stringify(shown) !== JSON.stringify(seen.at(-1))) seen.push(shown);
  };
  const frame = () => {
    port.port2.postMessage(0);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

let code = 0;
try {
  await twoEngines(
    'remote-typing',
    async ({ cloud, page, peer, bName, remote }) => {
      await observeTerminals(page);
      const { content } = await showMachines(page);
      const name = 'Typing';
      const { sessionId } = await peer.c2.call('sessions.create', {
        agentId: LINE_EDITOR.id,
        home: peer.work,
        name,
      });
      assert((await peer.c2.call('sessions.start', { sessionId })).ok);
      await openAgentOnMachine(content, bName, name);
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

      const open = async (program) => {
        await showMachines(page);
        const { sessionId } = await peer.c2.call('sessions.create', {
          agentId: program.id,
          home: peer.work,
          name: program.id,
        });
        assert((await peer.c2.call('sessions.start', { sessionId })).ok);
        await openAgentOnMachine(content, bName, program.id);
        const id = `machine:${remote}:${sessionId}`;
        const ready = () =>
          pollUntil(
            async () => (await logicalLines(page, id))?.some((l) => l.startsWith('❯')),
            15_000,
            20,
          );
        assert(await ready(), 'The agent never drew its input box');
        const take = page.getByRole('button', { name: 'Take control', exact: true });
        if (await take.isVisible()) await take.click();
        await page.evaluate((id) => window.__terms[id].focus(), id);
        await page.evaluate(watchLine, id);
      };
      const TEXT = 'the quick brown fox jumps over it';
      const typeAndCount = async () => {
        await page.keyboard.type(TEXT, { delay: 60 });
        const all = () =>
          page.evaluate((text) => window.__line.picture.includes(`❯ ${text}`), TEXT);
        assert(await pollUntil(all, 15_000, 20), 'The agent never showed the whole text');
        const seen = await page.evaluate(() => window.__line.seen);
        const back = seen.filter(
          ({ text }, i) => !TEXT.startsWith(text) || text.length < (seen[i - 1]?.text.length ?? 0),
        );
        assert.deepEqual(back, [], `${back.length} steps back in ${TEXT.length} keys`);
        return seen;
      };
      cloud.delayRelay(100);

      phase('nothing goes back in an agent that redraws all the time');
      await open(BUSY);
      const busy = await typeAndCount();
      assert(
        busy.some(({ drawn }) => drawn),
        'No letter was shown before the other computer had it',
      );

      phase('nothing goes back when the agent answers a second late');
      await open(LATE);
      const late = await typeAndCount();
      assert(
        late.some(({ drawn, text }) => drawn && text.length >= 10),
        'The letters waited for the late agent',
      );

      phase('letters go with the picture when an agent never ends its redraw');
      await page.keyboard.press('Enter');
      await page.keyboard.type('hang', { delay: 60 });
      await page.keyboard.press('Enter');
      const asked = () => page.evaluate(() => window.__line.picture.includes('Allow this?'));
      assert(await pollUntil(asked, 15_000, 20), 'The question never came on screen');
      await page.keyboard.type('yes');
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50))),
      );
      const { drawn } = await page.evaluate(() => window.__line.seen.at(-1));
      assert.equal(drawn, false, 'Letters were drawn over a question');
    },
    { peerAgents: [LINE_EDITOR, BUSY, LATE] },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
