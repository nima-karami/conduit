import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  finishScenario,
  hcTerminalOf,
  logicalLines,
  ownHc,
  phase,
  pollUntil,
} from '../../harness.mjs';
import { openMachine, runningAgent, showMachines } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

// Raw mode: on Windows Node learns of a new size only while it reads the console.
const BOX_AGENT = {
  id: 'e2e-box',
  label: 'Box',
  command: process.execPath,
  args: [
    '-e',
    String.raw`const draw=()=>{const line='='.repeat(process.stdout.columns);process.stdout.write('\x1b[H\x1b[2J'+line+'\r\nBOX\r\n'+line)};draw();process.stdin.setRawMode(true).resume();process.stdout.on('resize',draw);setInterval(()=>{},1e6)`,
  ],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
};
const LATENCY_MS = 50;
const TERMINAL_BUDGET_MS = 2_000;

async function observeTerminalOpening(page, id, session, machine) {
  await page.evaluate(
    ({ id, session, machine }) => {
      const timing = window.__conduitTerminalTiming;
      if (!timing?.rendererBundleLoaded)
        throw Error(
          'Build the instrumented renderer with terminal-timing-bundle.mjs before profiling.',
        );
      timing.qualifiedId = id;
      timing.session = session;
      timing.machine = machine;
      timing.steps = [];
    },
    { id, session, machine },
  );
  return () => page.evaluate(() => window.__conduitTerminalTiming);
}

/** Notes every picture that a new terminal gets, from its first moment on. */
function notePictures() {
  window.__pictures = {};
  window.__terms = new Proxy(window.__terms, {
    set(terms, id, term) {
      const seen = [];
      window.__pictures[id] = seen;
      term.onWriteParsed(() => {
        const { active } = term.buffer;
        const line = (y) => active.getLine(active.baseY + y)?.translateToString(true) ?? '';
        if (!line(0).startsWith('=')) return;
        const { cols, rows } = term;
        const whole = line(0) === '='.repeat(cols) && line(1) === 'BOX';
        seen.push({ at: performance.now(), cols, rows, whole });
      });
      terms[id] = term;
      return true;
    },
  });
}

function relayTurns(deliveries, click, firstByte) {
  const throughFirstByte = deliveries.filter(({ at }) => click <= at && at <= firstByte);
  const alternating = throughFirstByte.filter(
    ({ inbound }, index) => !index || inbound !== throughFirstByte[index - 1].inbound,
  );
  return {
    deliveredFramesToFirstByte: throughFirstByte.length,
    directionalRoundTripsToFirstByte: Math.floor(alternating.length / 2),
    directionChangesAtMs: alternating.map(({ at, inbound }) => ({ ms: at - click, inbound })),
  };
}

let code = 0;
try {
  await twoEngines(
    'terminal-on-open',
    async ({ cloud, page, peer, bName, remote, directory }) => {
      await observeTerminals(page);
      const { content } = await showMachines(page);
      await openMachine(content, bName);
      cloud.delayRelay(LATENCY_MS);
      // The relay sees only sealed frames. The dashboard's own questions to that computer must have
      // ended, so that any frame counted below is one the session caused.
      let frames = -1;
      const quiet = await pollUntil(
        () => {
          const was = frames;
          frames = cloud.relayed.frames;
          return frames === was;
        },
        10_000,
        20 * LATENCY_MS,
      );
      assert(quiet, 'The relay never went quiet');

      phase('terminal output exists before anyone opens the session');
      const before = { ...cloud.relayed };
      const name = 'Unopened terminal';
      const { sessionId } = await peer.c2.call('sessions.create', {
        agentId: ECHO_AGENT,
        home: peer.work,
        name,
      });
      const started = await peer.c2.call('sessions.start', { sessionId });
      assert(started.ok);
      const row = runningAgent(content, name);
      await row.waitFor();

      const terminal = await pollUntil(() => {
        const active = hcTerminalOf(peer.userData, sessionId);
        if (!active) return false;
        const screen = ownHc(peer.userData, ['read', active.address]);
        return screen.status === 0 && screen.out.includes('E2E-READY') && active;
      }, 8_000);
      assert(terminal, 'The second Engine did not start the echo fixture');
      const send = (marker) => {
        const reply = ownHc(peer.userData, ['send', terminal.address, marker]);
        assert.equal(reply.status, 0, reply.out);
      };
      const stored = 'before-open';
      send(stored);
      assert(
        await pollUntil(() => {
          const screen = ownHc(peer.userData, ['read', terminal.address]);
          return screen.status === 0 && screen.out.includes(`ECHO:${stored}`);
        }, 5_000),
        'Output was never produced on the second machine before the click',
      );
      // Wait for the Engine to report the session over HTTP, independently of the relay.
      assert(
        await pollUntil(
          async () =>
            (await directory()).sessions.some(
              (s) => s.machine === remote && s.session === sessionId,
            ),
          10_000,
        ),
      );
      const id = `machine:${remote}:${sessionId}`;
      assert.equal(await logicalLines(page, id), null);
      assert.equal(
        await pollUntil(() => cloud.relayed.frames !== before.frames, 10 * LATENCY_MS, 20),
        null,
        'The relay forwarded a frame while the terminal was still unopened',
      );
      assert.deepEqual(
        cloud.relayed,
        before,
        'The relay carried frames before the session was opened',
      );
      console.log(
        `[terminal-on-open] before click: ${cloud.relayed.frames - before.frames} frames forwarded`,
      );

      const artifacts = process.env.E2E_ARTIFACT_DIR;
      const timing = process.env.CONDUIT_E2E_TERMINAL_TIMING === '1';
      const cpuStat = timing && process.env.CONDUIT_E2E_TIMING_CPU_STAT;
      const probe = timing ? await observeTerminalOpening(page, id, sessionId, remote) : null;
      const deliveries = [];
      if (probe) {
        cloud.observeRelay((from, to, at) => {
          if (from === remote || to === remote) deliveries.push({ at, inbound: from === remote });
        });
        await row.evaluate((element) =>
          element.addEventListener(
            'click',
            () => {
              window.__conduitTerminalTiming.pointerClick = Date.now();
            },
            { capture: true, once: true },
          ),
        );
      }

      phase('the clicked terminal shows existing and live output over the delayed relay');
      const cpuBeforeClick = cpuStat ? readFileSync(cpuStat, 'utf8') : undefined;
      const fromClick = performance.now();
      const click = Date.now();
      let savedOutput;
      let freshOutput;
      try {
        assert.deepEqual(cloud.relayed, before, 'The relay forwarded a frame before the click');
        await row.click({ timeout: TERMINAL_BUDGET_MS });
        let typed = 0;
        const seen = (marker) =>
          pollUntil(
            async () =>
              (await logicalLines(page, id))?.some((line) => line.includes(`ECHO:${marker}`)),
            Math.max(0, TERMINAL_BUDGET_MS + typed - (performance.now() - fromClick)),
            20,
          );
        assert(
          await seen(stored),
          'The terminal did not show its existing output within two seconds',
        );
        savedOutput = Date.now();
        const live = 'after-open';
        // The budget is the product's: the time this scenario takes to type is not part of it.
        const typing = performance.now();
        send(live);
        typed = performance.now() - typing;
        assert(
          await seen(live),
          'The terminal did not show live output within two seconds of opening',
        );
        freshOutput = Date.now();
        const elapsed = performance.now() - fromClick - typed;
        assert(elapsed <= TERMINAL_BUDGET_MS, `Live terminal took ${elapsed.toFixed(0)} ms`);
        assert(cloud.relayed.frames > before.frames);
        console.log(
          `[terminal-on-open] click to live output: ${elapsed.toFixed(0)} ms with ${LATENCY_MS} ms relay delay`,
        );
        if (artifacts) {
          mkdirSync(artifacts, { recursive: true });
          writeFileSync(
            join(artifacts, 'terminal-on-open-measurements.json'),
            JSON.stringify({
              framesBeforeOpen: 0,
              framesAfterOpen: cloud.relayed.frames - before.frames,
              relayDelayMs: LATENCY_MS,
              clickToLiveOutputMs: Math.round(elapsed),
            }),
          );
        }
      } finally {
        if (probe) {
          const cpuAfterOpen = cpuStat ? readFileSync(cpuStat, 'utf8') : undefined;
          cloud.observeRelay(undefined);
          {
            const marks = await probe();
            const { firstByte } = marks;
            const report = {
              clickAt: click,
              timesFromClickMs: Object.fromEntries(
                Object.entries({ ...marks, savedOutput, freshOutput })
                  .filter(([, time]) => typeof time === 'number')
                  .map(([key, time]) => [key, Math.round(time - click)]),
              ),
              ...relayTurns(deliveries, click, firstByte),
              ...(marks.steps.length && {
                applicationSteps: marks.steps.map(([at, event]) => ({ ms: at - click, event })),
              }),
            };
            console.log(`[terminal-timing] ${JSON.stringify(report)}`);
            if (artifacts) {
              mkdirSync(artifacts, { recursive: true });
              if (cpuBeforeClick !== undefined && cpuAfterOpen !== undefined) {
                writeFileSync(join(artifacts, 'cpu-at-click.stat'), cpuBeforeClick);
                writeFileSync(join(artifacts, 'cpu-after-open.stat'), cpuAfterOpen);
              }
              writeFileSync(
                join(artifacts, 'terminal-on-open-timing.json'),
                JSON.stringify(report, null, 2),
              );
            }
            if (freshOutput !== undefined) {
              assert(
                marks.channelOpenSent &&
                  marks.channelOpenReturned &&
                  marks.firstTerminalReply &&
                  firstByte,
                'The terminal opened but the diagnostic did not observe all channel milestones',
              );
            }
          }
        }
      }

      phase('a program that fills the width has the size of this window from its first picture on');
      await page.evaluate(notePictures);
      for (const trip of [20, 100, 200]) {
        cloud.delayRelay(0);
        await showMachines(page);
        const name = `Box ${trip}`;
        const { sessionId } = await peer.c2.call('sessions.create', {
          agentId: BOX_AGENT.id,
          home: peer.work,
          name,
        });
        assert((await peer.c2.call('sessions.start', { sessionId })).ok);
        const drawn = await pollUntil(() => {
          const active = hcTerminalOf(peer.userData, sessionId);
          return active && ownHc(peer.userData, ['read', active.address]).out.includes('BOX');
        }, 8_000);
        assert(drawn, 'The box was never drawn');
        await openMachine(content, bName);
        const box = runningAgent(content, name);
        await box.waitFor();
        cloud.delayRelay(trip / 2);
        await page.evaluate(() => {
          addEventListener('click', () => (window.__clicked = performance.now()), {
            capture: true,
            once: true,
          });
        });
        await box.click();
        const id = `machine:${remote}:${sessionId}`;
        const take = page.getByRole('button', { name: 'Take control', exact: true });
        assert(
          await pollUntil(
            () => page.evaluate((id) => window.__pictures[id]?.length, id),
            5_000,
            20,
          ),
          'The box never came on screen',
        );
        // Long enough for a second size, which is what must not come.
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        assert.equal(await take.isVisible(), false, 'The window did not get control');
        const { pictures, size } = await page.evaluate((id) => {
          const { cols, rows } = window.__terms[id];
          const pictures = window.__pictures[id].map((p) => ({
            ...p,
            at: p.at - window.__clicked,
          }));
          return { pictures, size: { cols, rows } };
        }, id);
        const own = pictures.find((p) => p.whole && p.cols === size.cols && p.rows === size.rows);
        console.log(
          `[terminal-on-open] ${trip} ms trip: first picture ${pictures[0].cols}x${pictures[0].rows} after ${Math.round(pictures[0].at)} ms, at ${size.cols}x${size.rows} after ${Math.round(own?.at ?? -1)} ms`,
        );
        assert.notDeepEqual(
          size,
          { cols: 200, rows: 120 },
          'The window has the size it started with',
        );
        assert.equal(pictures[0], own, `Another size came first: ${JSON.stringify(pictures)}`);
      }
    },
    {
      peerAgents: [BOX_AGENT],
      appDirectory: process.env.CONDUIT_E2E_TIMING_APP,
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
