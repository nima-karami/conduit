import assert from 'node:assert/strict';
import { finishScenario, logicalLines, phase, pollUntil } from '../../harness.mjs';
import { openAgentOnMachine, showMachines } from '../../helpers/dashboard.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { evaluateMain } from '../../main-process-patch.mjs';

const LATENCY_MS = 400;
// Conduit takes an echo that comes later than this after the machine had the key for no proof.
const PROOF_MS = 300;
// Each way, while typing to an agent.
const AGENT_RELAY_MS = 100;
// Frames of one agent that may go unlooked at, as the font size changed under them.
const UNSEEN_FRAMES = 5;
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

// Draws an input box like an agent's again and again, one redraw after the other in two pieces, some of them late, and takes a key only after `late` ms.
const AGENT = String.raw`process.stdin.setRawMode(true);const late=Number(process.argv[1]);let line='',n=0,got=0,hung=false;const out=s=>process.stdout.write(s);function draw(){if(hung)return;const rule='─'.repeat(process.stdout.columns),at=3+line.length;const rows=['step '+n+++', keys '+got,'',rule,'❯ '+line,rule].map(s=>s+'\x1b[K');out('\x1b[?2026h\x1b[H'+rows.slice(0,3).join('\r\n'));setTimeout(()=>{out('\r\n'+rows.slice(3).join('\r\n')+'\x1b[J\x1b[4;'+at+'H\x1b[?2026l');setTimeout(draw,n%15?34:400)},6)}draw();function take(c){got++;if(c!=='\r'){line+=c;return}if(line==='hang'){hung=true;setTimeout(()=>out('\x1b[?2026h\x1b[H\x1b[2JAllow this? '),50)}line=''}process.stdin.on('data',d=>{for(const c of d.toString())setTimeout(take,late,c)})`;
const agent = (id, late) => ({
  ...LINE_EDITOR,
  id,
  label: id,
  args: ['-e', AGENT, String(late)],
});
const BUSY = agent('e2e-busy-agent', 0);
const LATE = agent('e2e-late-agent', 1000);

/** One rule above and one below, each as wide as the terminal. A folded rule can fill two rows exactly. */
function wholeBox(rows, y, cols) {
  const isRule = (row) => row?.startsWith('─') ?? false;
  const full = '─'.repeat(cols);
  return (
    rows[y - 1] === full && rows[y + 1] === full && !isRule(rows[y - 2]) && !isRule(rows[y + 2])
  );
}

/** Notes in which order a terminal gets its keys, sizes and pictures, from its first moment on. */
function noteEvents() {
  window.__events = {};
  window.__terms = new Proxy(window.__terms, {
    set(terms, id, term) {
      const start = performance.now();
      const events = [];
      window.__events[id] = events;
      const note = (what) => events.push(`${Math.round(performance.now() - start)} ms ${what}`);
      const mirrored = () =>
        term.element?.closest('.terminal-grid-scroll')?.matches('.terminal-grid-scroll--mirror');
      let mirror;
      let writes = 0;
      term.onData((data) => note(`key ${JSON.stringify(data)}`));
      term.onResize(({ cols, rows }) => note(`size ${cols}x${rows}`));
      term.onWriteParsed(() => {
        if (++writes <= 3) note(`output ${writes}`);
      });
      let pictures = 0;
      term.onRender(() => {
        if (++pictures <= 3) note(`picture ${pictures}`);
        if (mirror === mirrored()) return;
        mirror = mirrored();
        note(mirror ? 'without control' : 'with control');
      });
      terms[id] = term;
      return true;
    },
  });
}

/** Keeps what each frame shows on the input line: the picture xterm drew last, with the letters over it. */
function watchLine(id) {
  const term = window.__terms[id];
  const layer = term.element.querySelector('.typing-overlay');
  const screen = term.element.querySelector('.xterm-screen');
  const seen = [];
  /** Letters over anything but the input line between its rules, which may still have another width. */
  const astray = [];
  /** What the line showed when the terminal changed its size. */
  const resizes = [];
  const line = { seen, astray, resizes, picture: '', unseen: 0 };
  /** For a case that failed: what the terminal has, which can be more than it shows. */
  window.__state = () => {
    const { active } = term.buffer;
    const top = (rows) => rows.slice(0, 8).map((row) => row.trimEnd().slice(0, 60));
    return {
      shows: top(line.picture.split('\n')),
      has: top(
        Array.from({ length: term.rows }, (_, y) =>
          active.getLine(active.viewportY + y).translateToString(),
        ),
      ),
      held: term.modes.synchronizedOutputMode,
      focused: document.activeElement === term.textarea,
      last: seen.slice(-5),
      events: window.__events[id].slice(0, 60),
    };
  };
  term.onResize(() => resizes.push(seen.at(-1)?.text ?? ''));
  window.__line = line;
  // The buffer can be ahead of the picture, so there is nothing to see before xterm draws.
  let rows = null;
  term.onRender(() => {
    const { active } = term.buffer;
    rows = Array.from({ length: term.rows }, (_, y) =>
      active.getLine(active.viewportY + y).translateToString(),
    );
    line.picture = rows.join('\n');
  });
  const port = new MessageChannel();
  // After the frame's own callbacks, xterm's among them.
  port.port1.onmessage = ({ data }) => {
    // The font size changed after this frame was drawn: the letters and the terminal are both still on screen in the old
    // size, and the next frame, which is looked at, is the first with the new one.
    if (!rows) return;
    if (data !== screen.clientHeight) {
      line.unseen++;
      return;
    }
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
      if (top === y && [y - 1, y + 1].every((row) => rows[row]?.startsWith('─')))
        text = text.slice(0, left) + over + text.slice(left + over.length);
      else astray.push({ over, top, there: rows[top] });
    }
    const shown = { text: text.slice(2).trimEnd(), drawn: !layer.hidden };
    if (JSON.stringify(shown) !== JSON.stringify(seen.at(-1))) seen.push(shown);
  };
  const frame = () => {
    port.port2.postMessage(screen.clientHeight);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

let code = 0;
try {
  await twoEngines(
    'remote-typing',
    async ({ app, cloud, page, peer, bName, remote }) => {
      await observeTerminals(page);
      await page.evaluate(noteEvents);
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
      // Right after a terminal opens, its size and picture can still change. In a shell that ends every proof.
      await page.evaluate((id) => {
        const term = window.__terms[id];
        window.__changes = 0;
        term.onResize(() => window.__changes++);
        const write = term.write.bind(term);
        term.write = (data, done) => {
          if (String(data).includes('\x1b[!p')) window.__changes++;
          write(data, done);
        };
      }, id);
      const changes = () => page.evaluate(() => window.__changes);
      // So the proof is a letter that came back in time with no such change since it was typed. Its echo can overtake the
      // word that the other computer has the key, which has to come too. After one more letter's round trip it is here.
      let line = '$ ';
      let inTime = false;
      let proven = false;
      const tries = [];
      for (const letter of 'hijkmn') {
        const before = await changes();
        const at = performance.now();
        await page.keyboard.type(letter);
        line += letter;
        assert(await shows(line), 'A letter never came back');
        const echoMs = Math.round(performance.now() - at - 2 * LATENCY_MS);
        const changed = (await changes()) - before;
        tries.push({ echoMs, changed });
        const earlier = inTime;
        inTime = echoMs < PROOF_MS && changed === 0;
        proven = earlier && inTime;
        if (proven) break;
      }
      assert(proven, `No two letters in a row came back in time: ${JSON.stringify(tries)}`);
      const text = `${line.slice(2)}ello`;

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
      assert(!early.some((l) => l.includes(`$ ${text}`)), 'The relay was not slow enough to tell');
      assert(await shows(`$ ${text}`), 'The other computer never echoed the text');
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
      assert(await shows(`GOT:${text}${'x'.repeat(40)}`), 'Joined keys were lost or changed');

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

      const open = async (program, { name = program.id, settled = true } = {}) => {
        await showMachines(page);
        const { sessionId } = await peer.c2.call('sessions.create', {
          agentId: program.id,
          home: peer.work,
          name,
        });
        assert((await peer.c2.call('sessions.start', { sessionId })).ok);
        await openAgentOnMachine(content, bName, name);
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
        if (!settled) return;
        // It opens in the machine's size, which doesn't fit in this window, and gets the window's own with control.
        const own = () =>
          page.evaluate((id) => {
            const term = window.__terms[id];
            const pane = term.element.closest('.terminal-grid-scroll');
            const screen = term.element.querySelector('.xterm-screen');
            const rows = window.__line.picture.split('\n');
            const y = rows.findIndex((row) => row.startsWith('❯'));
            const ready =
              !pane.classList.contains('terminal-grid-scroll--mirror') &&
              screen.clientHeight <= pane.clientHeight &&
              screen.clientWidth <= pane.clientWidth &&
              window.__whole(rows, y, term.cols);
            if (ready) window.__line.seen.length = window.__line.resizes.length = 0;
            return ready;
          }, id);
        assert(await pollUntil(own, 15_000, 20), 'The terminal never got its own size');
      };
      await page.evaluate(`window.__whole = ${wholeBox}`);
      const TEXT = 'the quick brown fox jumps over it';
      const typeText = async (midway) => {
        const half = midway ? 10 : TEXT.length;
        await page.keyboard.type(TEXT.slice(0, half), { delay: 60 });
        await midway?.();
        await page.keyboard.type(TEXT.slice(half), { delay: 60 });
        const rowIs = (text) =>
          page.evaluate(
            (row) => window.__line.picture.split('\n').some((r) => r.trimEnd() === row),
            `❯ ${text}`,
          );
        assert(await pollUntil(() => rowIs(TEXT), 15_000, 20), 'The agent never had just the text');
        const line = await page.evaluate(() => window.__line);
        assert.deepEqual(line.astray, [], 'Letters were drawn outside the input line');
        assert(line.unseen <= UNSEEN_FRAMES, `${line.unseen} frames were not looked at`);
        return line;
      };
      const typeAndCount = async () => {
        const { seen, resizes } = await typeText();
        assert.deepEqual(resizes, [], 'The terminal changed its size again');
        const back = seen.filter(
          ({ text }, i) => !TEXT.startsWith(text) || text.length < (seen[i - 1]?.text.length ?? 0),
        );
        assert.deepEqual(back, [], `${back.length} steps back in ${TEXT.length} keys`);
        return seen;
      };
      cloud.delayRelay(AGENT_RELAY_MS);

      const failures = [];
      /** Each case has its own agent, so one that fails says nothing about the others. */
      const attempt = async (label, run) => {
        phase(label);
        try {
          await page.evaluate(() => {
            window.__line = window.__state = undefined;
          });
          await run();
        } catch (error) {
          console.error(`${label}:`, error);
          console.error(JSON.stringify(await page.evaluate(() => window.__state?.()), null, 1));
          failures.push(label);
        }
      };

      await attempt('nothing goes back in an agent that redraws all the time', async () => {
        await open(BUSY);
        const seen = await typeAndCount();
        assert(
          seen.some(({ drawn }) => drawn),
          'No letter was shown before the other computer had it',
        );
      });

      await attempt('nothing goes back when the agent answers a second late', async () => {
        await open(LATE);
        const seen = await typeAndCount();
        assert(
          seen.some(({ drawn, text }) => drawn && text.length >= 10),
          'The letters waited for the late agent',
        );
      });

      await attempt('what is typed arrives once and whole while the size changes', async () => {
        await open(BUSY, { name: 'e2e-resized-agent', settled: false });
        // The size a terminal gets as it opens can come before the first letter, so the window changes too.
        const narrower = async () => {
          const begun = () => page.evaluate(() => Boolean(window.__line.seen.at(-1)?.text));
          assert(await pollUntil(begun, 15_000, 20), 'No letter came on screen');
          await evaluateMain(app, ({ BrowserWindow }) => {
            const [win] = BrowserWindow.getAllWindows();
            const [width, height] = win.getContentSize();
            win.setContentSize(width - 200, height);
          });
        };
        const { resizes } = await typeText(narrower);
        assert(
          resizes.some((text) => text !== ''),
          'The terminal kept its size after the first letter',
        );
      });

      await attempt('letters go with the picture when an agent never ends its redraw', async () => {
        await open(LATE, { name: 'e2e-hanging-agent' });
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
        assert.deepEqual(await page.evaluate(() => window.__line.astray), []);
      });
      assert.deepEqual(failures, [], 'Cases failed; each is reported above');
    },
    { peerAgents: [LINE_EDITOR, BUSY, LATE] },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
