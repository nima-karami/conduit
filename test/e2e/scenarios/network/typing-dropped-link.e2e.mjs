import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  finishScenario,
  fixtureMkdtemp,
  logicalLines,
  openSession,
  phase,
  pollUntil,
} from '../../harness.mjs';
import { observeTerminals, withSharedMachine } from '../../helpers/people.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

// Each key once, so what is missing can be told from what is there.
const typed = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/** The bytes that reach the program, from the program's own side. */
const record =
  "process.stdin.setRawMode(true);process.stdin.on('data',d=>require('fs').appendFileSync('keys.bin',d));console.log('rec'+'ording')";

const inOrder = (part, whole) => {
  let at = 0;
  for (const key of part) {
    const found = whole.indexOf(key, at);
    if (found < 0) return false;
    at = found + 1;
  }
  return true;
};

async function dropped({ page: owner, guest, cloud, owner: { network }, local, directory }) {
  await observeTerminals(owner);
  const folder = fixtureMkdtemp('typing-dropped-');
  const session = await openSession(owner, { path: folder });
  await owner.evaluate(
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
      level: 'control',
      agentsToo: false,
      on: { kind: 'machine', id: local },
    },
  );
  const machine = (await directory()).machines.find((m) => m.id === local).name;
  const keys = path.join(folder, 'keys.bin');
  const received = () => (fs.existsSync(keys) ? fs.readFileSync(keys, 'latin1') : '');

  await webAccount(
    'typing-dropped-guest',
    async ({ page: sam, login }) => {
      // The page's own relay socket, so the test can lose what is on it and then end it.
      await sam.addInitScript(() => {
        const Real = window.WebSocket;
        window.__sockets = [];
        window.WebSocket = class extends Real {
          constructor(...args) {
            super(...args);
            window.__sockets.push(this);
          }
          send(data) {
            if (!this.muted) super.send(data);
          }
        };
      });
      await login();
      phase('the owner starts a recorder, and Sam takes control from a browser');
      await owner.getByRole('button', { name: 'Editor', exact: true }).click();
      await owner.bringToFront();
      await owner.locator('.xterm:visible').click();
      await owner.keyboard.type(`node -e "${record}"`);
      await owner.keyboard.press('Enter');
      assert(
        await pollUntil(
          async () => (await logicalLines(owner, session))?.some((l) => l.trim() === 'recording'),
          30000,
        ),
        'the recorder did not start',
      );
      await sam
        .getByRole('navigation', { name: 'Dashboard' })
        .getByRole('button', { name: /^Machines\b/ })
        .click();
      const title = (await guest.directory()).sessions.find((s) => s.session === session).title;
      await sam
        .getByRole('article', { name: machine, exact: true })
        .getByRole('button', { name: title, exact: true })
        .click();
      const bar = sam.locator('.session-bar:visible');
      await bar.getByRole('button', { name: 'Take control', exact: true }).click();
      await owner
        .getByRole('group', { name: 'Sam wants control', exact: true })
        .getByRole('button', { name: 'Allow' })
        .click();
      await bar.getByRole('button', { name: 'Take control', exact: true }).waitFor({
        state: 'detached',
      });

      phase('the connection drops while Sam types, one key at a time');
      await sam.bringToFront();
      await sam.locator('.xterm:visible').click();
      await sam.keyboard.type(typed.slice(0, 20), { delay: 40 });
      // What a dying link does: it takes frames and delivers none, and only then is found to be dead.
      await sam.evaluate(() => {
        for (const socket of window.__sockets) socket.muted = true;
      });
      await sam.keyboard.type(typed.slice(20, 30), { delay: 40 });
      await sam.evaluate(() => {
        for (const socket of window.__sockets) socket.close();
      });
      await sam.keyboard.type(typed.slice(30), { delay: 40 });

      const kept = sam.locator('.terminal-unsent__text:visible');
      const show = sam.getByRole('button', { name: 'Show', exact: true });
      // It may be a password, so it is not on screen until asked for.
      const unsent = async () => {
        if (await show.isVisible()) {
          assert.equal(await kept.count(), 0, 'kept text was on screen before Show');
          await show.click();
        }
        return (await kept.count()) ? await kept.textContent() : '';
      };
      let lost = '';
      const accounted = async () => {
        lost = await unsent();
        const got = received();
        return [...typed].every((key) => got.includes(key) || lost.includes(key));
      };
      assert(
        await pollUntil(accounted, 60000),
        `typed text disappeared: received "${received()}", kept "${lost}"`,
      );
      assert(inOrder(received(), typed), `received out of order: "${received()}"`);
      assert(inOrder(lost, typed), `kept out of order: "${lost}"`);
      console.log(`received ${received().length}, kept ${lost.length} of ${typed.length}`);

      phase('Sam sends what was kept, and it arrives');
      if (lost) {
        const send = sam.getByRole('button', { name: 'Send again', exact: true });
        await send.click({ timeout: 60000 });
        assert(
          await pollUntil(() => received().endsWith(lost), 30000),
          `"Send again" did not deliver: "${received()}"`,
        );
        await kept.waitFor({ state: 'detached' });
      }
    },
    cloud,
    'Sam',
  );
}

let code = 0;
try {
  await withSharedMachine('typing-dropped-link', dropped, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
