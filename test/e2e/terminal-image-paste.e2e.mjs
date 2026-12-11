import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { APP_VERSION } from './auto-resume-helpers.mjs';
import { c2Auth } from './c2-auth.mjs';
import { C2 } from './c2-peer.mjs';
import { assert, logicalLines, pollUntil, REPO, runScenario, writeToTerminal } from './harness.mjs';
import { SERVER_PROTOCOL_GENERATION, teardownNames } from './harness-server-teardown.mjs';
import { ECHO_AGENT, linkView, networkState, startServer } from './net-helpers.mjs';
import { bracketedPastes } from './paste-input.mjs';

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const shots = process.env.CONDUIT_E2E_SHOTS;
const sshEnv = {
  CONDUIT_SSH_PATH: process.execPath,
  CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify([join(REPO, 'test/e2e/fixtures/fake-ssh.cjs')]),
};

async function connect(userDataDir) {
  let client;
  const { serverEndpoint } = teardownNames(userDataDir, process.platform, tmpdir());
  assert(
    await pollUntil(
      async () => {
        try {
          client = await C2.open(serverEndpoint);
          await client.call('hello', {
            appVersion: APP_VERSION,
            generation: SERVER_PROTOCOL_GENERATION,
            auth: c2Auth(userDataDir),
          });
          return true;
        } catch {
          client?.close();
          return false;
        }
      },
      30_000,
      250,
    ),
    'the app server did not accept a connection',
  );
  return client;
}

await runScenario(
  'terminal-image-paste',
  async ({ app, page, userDataDir, log }) => {
    const a = await connect(userDataDir);
    let b;
    let receiverTemp;
    try {
      // hc can run B under a different Windows logon session from this fixture.
      if (process.platform === 'win32') {
        receiverTemp = mkdtempSync(join(tmpdir(), 'linked-receiver-images-'));
      }
      b = await startServer(
        'b',
        receiverTemp ? { serverEnv: { TEMP: receiverTemp, TMP: receiverTemp } } : undefined,
      );
      const runtime = process.env.XDG_RUNTIME_DIR;
      const parent =
        receiverTemp ??
        (process.platform === 'linux' && runtime && isAbsolute(runtime) ? runtime : tmpdir());
      const receiverRoot = join(
        realpathSync.native(parent),
        `conduit-images-${createHash('sha256').update(b.userData).update(':linked').digest('hex').slice(0, 24)}`,
      );
      const { machineId: bId } = await networkState(b);
      const link = await a.call('link.sshAdd', {
        ssh: {
          target: 'fake',
          node: process.execPath,
          mainJs: join(REPO, 'out/server/main.js'),
          userData: b.userData,
        },
      });
      assert(link.ok && link.machineId === bId, 'the fake SSH link did not connect');
      assert(
        await pollUntil(async () => (await linkView(a, bId))?.state === 'up', 15_000),
        'SSH link stayed down',
      );

      const { sessionId } = await b.c2.call('sessions.create', {
        agentId: ECHO_AGENT,
        home: b.work,
      });
      b.c2.notify('term.resize', { sessionId, cols: 100, rows: 30 });
      assert((await b.c2.call('sessions.start', { sessionId })).ok, 'remote echo did not start');

      await page.evaluate(() => {
        window.__terms = {};
      });
      const machineName = (await networkState({ c2: a })).machines.find(
        (m) => m.machine_id === bId,
      )?.machine;
      assert(machineName, 'the linked machine has no UI name');
      await page.getByRole('treeitem', { name: `${machineName}, connected`, exact: true }).click();
      const machinePage = page.locator('.link-page');
      await machinePage
        .getByRole('heading', { name: 'Sessions', exact: true })
        .locator('..')
        .getByRole('button', { name: 'Open', exact: true })
        .click();
      const term = page.locator('.remote-pane-body .xterm');
      await term.waitFor({ state: 'visible' });
      const key = `remote:${bId}:${sessionId}`;
      assert(
        await pollUntil(
          async () => (await logicalLines(page, key))?.some((line) => line.includes('E2E-READY')),
          10_000,
        ),
        'remote xterm never showed the echo program',
      );
      // Exercise focus reporting even on hosts whose PTY does not enable it.
      await writeToTerminal(page, key, '\x1b[?1004h\x1b[?2004h');
      await page
        .locator('.remote-pane-head')
        .getByRole('button', { name: 'Close session' })
        .focus();
      await page.evaluate((id) => {
        window.__pasteInput = '';
        window.__remoteOutput = '';
        window.__terms[id].onData((data) => {
          window.__pasteInput += data;
        });
        window.agentDeck.subscribe((event) => {
          if (event.type === 'remote:data') window.__remoteOutput += event.data;
        });
      }, key);

      const png = await app.evaluate(({ clipboard, nativeImage }, image) => {
        clipboard.writeImage(nativeImage.createFromDataURL(`data:image/png;base64,${image}`));
        return clipboard.readImage().toPNG().toString('base64');
      }, PNG);

      const readInput = () => page.evaluate(() => window.__pasteInput);
      const checkImage = async (index, expected) => {
        let frame;
        assert(
          await pollUntil(async () => {
            frame = bracketedPastes(await readInput())[index];
            return frame !== undefined;
          }, 30_000),
          `image paste did not send a complete frame: ${JSON.stringify(await readInput())}`,
        );
        const path = frame.text.trim().replace(/^(['"])(.*)\1$/, '$2');
        const actualRoot = dirname(dirname(realpathSync.native(path)));
        assert(
          relative(receiverRoot, actualRoot) === '',
          `image path belongs to the wrong host: ${JSON.stringify(path)}, expected root ${receiverRoot}`,
        );
        assert(
          readFileSync(path).toString('base64') === expected,
          'receiver did not stage the image bytes',
        );
        await page.waitForFunction((value) => window.__remoteOutput.includes(value), path, {
          timeout: 10_000,
        });
        return path;
      };

      await term.click();
      await page.waitForFunction(() => window.__pasteInput.includes('\x1b[I'));
      await page.keyboard.press('Control+V');
      const firstPath = await checkImage(0, png);
      assert(
        await term.locator('textarea').evaluate((element) => element === document.activeElement),
        'terminal lost keyboard focus after paste',
      );

      const termBox = await term.boundingBox();
      assert(termBox, 'remote xterm has no bounds');
      await page.mouse.click(termBox.x + 35, termBox.y + 35, { button: 'right' });
      const paste = page.getByRole('menuitem', { name: 'Paste', exact: true });
      await paste.waitFor({ state: 'visible' });
      const menuBox = await paste.boundingBox();
      assert(
        menuBox &&
          Math.abs(menuBox.x - termBox.x - 35) < 30 &&
          Math.abs(menuBox.y - termBox.y - 35) < 30,
        'Paste menu did not open beside the pointer',
      );
      if (shots) await page.screenshot({ path: join(shots, 'linked-terminal-paste-menu.png') });
      await paste.click();
      await checkImage(1, png);

      await page.keyboard.press('Shift+F10');
      await paste.waitFor({ state: 'visible' });
      await page.keyboard.press('Enter');
      await checkImage(2, png);

      const files = await page.evaluateHandle((data) => {
        const transfer = new DataTransfer();
        transfer.items.add(
          new File(
            [Uint8Array.from(atob(data), (value) => value.charCodeAt(0))],
            'dropped image.png',
            { type: 'image/png' },
          ),
        );
        return transfer;
      }, PNG);
      await term.dispatchEvent('dragover', { dataTransfer: files });
      assert(
        await page.locator('.remote-pane-body--dragover').evaluate((element) => {
          const overlay = getComputedStyle(element, '::after');
          return overlay.borderTopStyle === 'dashed' && overlay.pointerEvents === 'none';
        }),
        'missing drop affordance',
      );
      if (shots) await page.screenshot({ path: join(shots, 'linked-terminal-image-drop.png') });
      await term.dispatchEvent('drop', { dataTransfer: files });
      await files.dispose();
      await checkImage(3, PNG);
      assert(!(await readInput()).includes('\r'), 'paste submitted the foreground program');

      await b.c2.call('sessions.remove', { sessionId });
      assert(
        await pollUntil(() => !existsSync(firstPath), 10_000),
        'remote session close left staged images',
      );
      log('Keyboard, pointer menu, keyboard menu and drop staged verified image bytes across SSH');
    } finally {
      a.close();
      try {
        await b?.stop();
      } finally {
        if (receiverTemp) rmSync(receiverTemp, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  },
  { env: sshEnv },
);
