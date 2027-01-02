import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, logicalLines, phase, pollUntil } from '../../harness.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { tap } from '../../helpers/touch.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const captureOnly = process.env.CONDUIT_COMPACT_EDITOR_CAPTURE_ONLY === '1';
/** Wholly on the screen, so a person can see and press it. */
async function inside(page, locator, label) {
  await locator.waitFor();
  const box = await locator.boundingBox();
  const { width, height } = page.viewportSize();
  assert(
    box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
    `${label}: ${JSON.stringify(box)} outside ${width}x${height}`,
  );
  return box;
}
let code = 0;
try {
  await twoEngineDirectory(
    'compact-editor',
    async ({ cloud, peer, directory, bName, remote, owner }) => {
      const name = 'Compact terminal';
      const notePath = join(peer.work, 'phone-note.md');
      writeFileSync(notePath, '# Phone note\n');
      for (const args of [
        ['init', '-q'],
        ['add', 'phone-note.md'],
        ['-c', 'user.name=Conduit QA', '-c', 'user.email=qa@example.test', 'commit', '-qm', 'Note'],
      ])
        execFileSync('git', args, { cwd: peer.work });
      writeFileSync(notePath, '# Phone note\n\nThe working copy changed.\n');
      const { sessionId } = await peer.c2.call('sessions.create', {
        agentId: ECHO_AGENT,
        home: peer.work,
        name,
      });
      assert((await peer.c2.call('sessions.start', { sessionId })).ok);
      assert(
        await pollUntil(
          async () => (await directory()).sessions.some(({ session }) => session === sessionId),
          30_000,
        ),
      );

      await webAccount(
        'compact-editor',
        async ({ page, login }) => {
          await login();
          const views = page.getByRole('radiogroup', { name: 'View', exact: true });
          await views.getByRole('radio', { name: 'Editor', exact: true }).click();
          await page.setViewportSize({ width: 390, height: 844 });
          phase('a phone with no agent picked shows the Dashboard header and the agent list');
          const row = page.getByRole('treeitem', { name: /Compact terminal/ });
          await inside(page, row, 'agent row');
          await inside(page, page.getByRole('heading', { name: 'Agents', level: 1 }), 'title');
          await inside(page, page.locator('button.account'), 'account picture');
          await inside(page, page.locator('.needs-bell'), 'bell');
          assert.equal(await page.locator('.shell > .topbar').filter({ visible: true }).count(), 0);

          phase('a notice sits above the Dashboard tabs');
          const bar = await page.locator('.dash__tabs').boundingBox();
          const above = await page.locator('[data-toast-stack]').evaluate((node) => {
            const probe = document.createElement('div');
            probe.className = 'toast toast--info';
            probe.textContent = 'A notice over the phone list';
            node.append(probe);
            const { bottom } = probe.getBoundingClientRect();
            probe.remove();
            return bottom;
          });
          assert(above <= bar.y, JSON.stringify({ above, bar }));

          phase('Settings on a phone: one level at a time below the app bar');
          await tap(page, page.locator('button.account'));
          await tap(page, page.getByRole('menuitem', { name: 'Settings', exact: true }));
          const settings = page.getByRole('region', { name: 'Settings', exact: true });
          await settings.waitFor();
          const settingsBar = page.locator('.topbar[data-settings-phone]');
          await settingsBar.getByText('Conduit', { exact: true }).waitFor();
          await settingsBar.locator('button.account').waitFor();
          await settingsBar.locator('.needs-bell').waitFor();
          assert.deepEqual(await settingsBar.boundingBox(), { x: 0, y: 0, width: 390, height: 44 });
          assert.deepEqual(await settings.boundingBox(), { x: 0, y: 44, width: 390, height: 800 });
          const sections = page.locator('.settings__nav');
          const pane = page.locator('.settings__pane');
          await pane.waitFor({ state: 'hidden' });
          assert.equal((await sections.boundingBox()).width, 390);
          await tap(page, sections.getByRole('button', { name: 'Appearance', exact: true }));
          await sections.waitFor({ state: 'hidden' });
          assert.equal((await pane.boundingBox()).width, 390);
          const up = settings.getByRole('button', { name: 'All settings', exact: true });
          await inside(page, up, 'back to the sections');
          await tap(page, up);
          await pane.waitFor({ state: 'hidden' });
          await tap(page, sections.getByRole('button', { name: 'Back to Conduit' }));
          await settings.waitFor({ state: 'detached' });

          phase('open a remote agent from Dashboard at phone width');
          await row.click();
          const terminal = page.locator('.termpane:visible');
          await terminal.waitFor();
          const terminalNode = await terminal.elementHandle();
          const tabs = page.getByRole('tablist', { name: 'Agent views' });
          await tabs.waitFor();
          const evidence = process.env.CONDUIT_COMPACT_EDITOR_EVIDENCE;
          if (evidence) {
            mkdirSync(evidence, { recursive: true });
            await page.screenshot({ path: join(evidence, 'phone-390-early.png') });
          }
          assert.equal(await page.locator('.compact-editor__agent small').textContent(), bName);
          assert((await terminal.boundingBox()).width >= 385);
          for (const selector of [
            '.topbar',
            '.right-rail',
            '.statusbar',
            '[data-dock-region="sessions"]',
          ]) {
            assert.equal(
              await page
                .locator(`.workbench:visible ${selector}, .shell > ${selector}`)
                .filter({ visible: true })
                .count(),
              0,
              selector,
            );
          }

          phase('open the terminal composer');
          const input = page.getByRole('textbox', { name: 'Terminal message' });
          const send = page.getByRole('button', { name: 'Send', exact: true });
          const control = page.getByRole('button', { name: 'Control', exact: true });
          const take = page.getByRole('button', { name: 'Take control', exact: true });
          if (await take.isVisible()) await take.click();
          const id = `machine:${remote}:${sessionId}`;
          await input.fill('Keep this draft');

          phase('a notice sits above the composer');
          const stack = page.locator('[data-toast-stack]');
          await stack.evaluate((node) => {
            const notice = document.createElement('div');
            notice.className = 'toast toast--info';
            notice.dataset.probe = '';
            notice.textContent = 'A notice over the phone terminal';
            node.append(notice);
          });
          const composer = await page.locator('.phone-terminal-input').boundingBox();
          const notice = await stack.locator('[data-probe]').boundingBox();
          assert(notice.y + notice.height <= composer.y, JSON.stringify({ notice, composer }));
          if (process.env.CONDUIT_COMPACT_EDITOR_EVIDENCE) {
            mkdirSync(process.env.CONDUIT_COMPACT_EDITOR_EVIDENCE, { recursive: true });
            await page.screenshot({
              path: join(process.env.CONDUIT_COMPACT_EDITOR_EVIDENCE, 'phone-390-notice.png'),
            });
          }
          await stack.locator('[data-probe]').evaluate((node) => node.remove());

          phase('capture phone, narrow and wide widths');
          for (const theme of ['liquid-night']) {
            await page.setViewportSize({ width: 390, height: 844 });
            await input.waitFor();
            if (evidence)
              await page.screenshot({ path: join(evidence, `phone-390-${theme}-composer.png`) });
            await input.focus();
            // The desktop browser fixture exposes the same resize event as a phone's keyboard.
            await page.evaluate(() => {
              Object.defineProperty(visualViewport, 'height', { configurable: true, value: 540 });
              visualViewport.dispatchEvent(new Event('resize'));
            });
            await page.waitForFunction(() => document.querySelector('.shell').clientHeight === 540);
            assert((await send.boundingBox()).y + (await send.boundingBox()).height <= 540);
            if (evidence)
              await page.screenshot({
                path: join(evidence, `phone-390-${theme}-keyboard.png`),
                clip: { x: 0, y: 0, width: 390, height: 540 },
              });
            if (evidence) {
              await input.fill(
                Array.from(
                  { length: 7 },
                  (_, i) => `Line ${i + 1} ${'continues '.repeat(10)}`,
                ).join('\n'),
              );
              const field = await input.boundingBox();
              const term = await terminal.boundingBox();
              assert(field.height > 44 && field.height <= 126);
              assert(
                await input.evaluate((element) => element.scrollHeight > element.clientHeight),
              );
              assert(term.height >= (540 - term.y) / 2);
              await page.screenshot({
                path: join(evidence, 'phone-390-multiline-keyboard.png'),
                clip: { x: 0, y: 0, width: 390, height: 540 },
              });
            }
            await page.evaluate(() => {
              delete visualViewport.height;
              visualViewport.dispatchEvent(new Event('resize'));
            });
            await page.waitForFunction(() => document.querySelector('.shell').clientHeight === 844);
            await input.fill('Keep this draft');

            {
              const changes = tabs.getByRole('tab', { name: /^Changes/ });
              await tap(page, changes);
              await tabs.getByRole('tab', { name: 'Changes (1)', exact: true }).waitFor();
              if (evidence)
                await page.screenshot({ path: join(evidence, 'phone-390-changes-count.png') });
              await tabs.getByRole('tab', { name: 'Terminal' }).click();
            }
            await page.setViewportSize({ width: 800, height: 780 });
            const agents = page.getByRole('button', { name: 'Agents pane' });
            const filesRail = page.locator('.right-rail button[data-right-view="files"]');
            const left = page.locator('[data-compact-drawer="sessions"]');
            const right = page.locator('[data-compact-drawer="explorer"]');
            // The phone layout stays until the window hears of its new size.
            await filesRail.waitFor();
            const narrowBefore = await terminal.boundingBox();
            await agents.click();
            await left.waitFor();
            assert.equal((await terminal.boundingBox()).width, narrowBefore.width);
            if (evidence)
              await page.screenshot({ path: join(evidence, `narrow-800-${theme}-agents.png`) });
            {
              const agentInDrawer = left.getByRole('treeitem', { name: /Compact terminal/ });
              await agentInDrawer.click({ button: 'right' });
              const rename = page.getByRole('menuitem', { name: 'Rename', exact: true });
              await rename.waitFor();
              await page.keyboard.press('Escape');
              await rename.waitFor({ state: 'hidden' });
              assert(await left.isVisible());
            }
            await agents.focus();
            await page.keyboard.press('Escape');
            await left.waitFor({ state: 'hidden' });
            await page.waitForFunction(() =>
              document.activeElement?.hasAttribute('data-editor-drawer-toggle'),
            );
            await agents.click();
            await left.waitFor();
            await tap(page, filesRail);
            await right.waitFor();
            await left.waitFor({ state: 'hidden' });
            assert.equal((await terminal.boundingBox()).width, narrowBefore.width);
            if (evidence)
              await page.screenshot({ path: join(evidence, `narrow-800-${theme}-files.png`) });
            await filesRail.click();
            await right.waitFor({ state: 'hidden' });
            await filesRail.click();
            await right.waitFor();
            await page.mouse.click(narrowBefore.x + 20, narrowBefore.y + 35);
            await right.waitFor({ state: 'hidden' });
            await page.waitForFunction(
              () => document.activeElement?.getAttribute('data-right-view') === 'files',
            );
            await page.setViewportSize({ width: 1024, height: 780 });
            await agents.waitFor({ state: 'hidden' });
            assert(
              await terminalNode.evaluate((node) => node === document.querySelector('.termpane')),
            );
            if (evidence) await page.screenshot({ path: join(evidence, `wide-1024-${theme}.png`) });
            await page.setViewportSize({ width: 390, height: 844 });
            assert.equal(await input.inputValue(), 'Keep this draft');
          }

          if (captureOnly) return;

          phase('send to the remote shell and keep a draft across tabs and rotation');
          await input.fill('Phone terminal test');
          await send.click();

          assert(
            await pollUntil(
              async () =>
                (await logicalLines(page, id))?.some((line) =>
                  line.includes('ECHO:Phone terminal test'),
                ),
              20_000,
            ),
          );
          await page.waitForFunction(
            () => document.querySelector('.phone-terminal-input textarea')?.value === '',
          );
          await control.click();
          assert.equal(await control.getAttribute('aria-pressed'), 'true');
          await page.getByRole('button', { name: 'Arrow up', exact: true }).click();
          assert.equal(await control.getAttribute('aria-pressed'), 'false');
          await input.fill('Keep this draft');
          await tabs.getByRole('tab', { name: 'Files' }).click();
          await tabs.getByRole('tab', { name: 'Terminal' }).click();
          assert.equal(await input.inputValue(), 'Keep this draft');
          await page.setViewportSize({ width: 800, height: 540 });
          await input.waitFor({ state: 'hidden' });
          await page.setViewportSize({ width: 390, height: 844 });
          assert.equal(await input.inputValue(), 'Keep this draft');

          phase('the PTY uses the visible xterm dimensions at keyboard height');
          await page.evaluate(() => {
            Object.defineProperty(visualViewport, 'height', { configurable: true, value: 540 });
            visualViewport.dispatchEvent(new Event('resize'));
          });
          await page.waitForFunction(() => document.querySelector('.shell').clientHeight === 540);
          await input.fill('size');
          await send.click();
          assert(
            await pollUntil(async () => {
              const lines = await logicalLines(page, id);
              const fittedSize = await page.evaluate((id) => {
                const term = window.__terms[id];
                return `${term.cols}x${term.rows}`;
              }, id);
              return lines?.some((line) => line.includes(`SIZE:${fittedSize}`));
            }, 20_000),
          );
          await page.evaluate(() => {
            delete visualViewport.height;
            visualViewport.dispatchEvent(new Event('resize'));
          });
          await page.waitForFunction(() => document.querySelector('.shell').clientHeight === 844);

          phase('open a file edge to edge and Back returns to Files');
          await tabs.getByRole('tab', { name: 'Files' }).click();
          const note = page.getByRole('treeitem', { name: /phone-note.md/ });
          await note.click();
          await page.locator('.workbench[data-phone="document"]').waitFor();
          const doc = page.locator('.workbench[data-phone="document"] .docpage:visible');
          await doc.first().waitFor();
          assert((await doc.first().boundingBox()).width >= 385);
          await page.getByRole('button', { name: 'Back', exact: true }).click();
          await note.waitFor();
          await tabs.getByRole('tab', { name: 'Terminal' }).click();

          phase('diff and review open above the phone tab');
          const backFromPage = page.getByRole('button', { name: 'Back', exact: true });
          const changesTab = tabs.getByRole('tab', { name: /^Changes/ });
          await changesTab.click();
          await page.locator('.change__file').filter({ hasText: 'phone-note.md' }).click();
          await page
            .locator('.workbench[data-phone="document"] .difftab:visible')
            .first()
            .waitFor();
          await backFromPage.click();
          await changesTab.waitFor();
          await page.keyboard.press('ControlOrMeta+Shift+R');
          await page.locator('.workbench[data-phone="document"] .review:visible').first().waitFor();
          await backFromPage.click();
          await changesTab.waitFor();
          await tabs.getByRole('tab', { name: 'Terminal' }).click();

          phase('phone tabs replace the agent stop and browser Back restores its Dashboard row');
          await tabs.getByRole('tab', { name: 'Terminal' }).focus();
          await page.keyboard.press('ArrowRight');
          const files = tabs.getByRole('tab', { name: 'Files' });
          assert.equal(await files.getAttribute('aria-selected'), 'true');
          assert(await files.evaluate((element) => document.activeElement === element));
          assert.equal(await terminal.count(), 0);
          await page.evaluate(() => history.back());
          await row.waitFor();
          assert(await row.evaluate((element) => document.activeElement === element));
          await page.evaluate(() => history.forward());
          await files.waitFor();
          assert.equal(await files.getAttribute('aria-selected'), 'true');
          await tabs.getByRole('tab', { name: 'Terminal' }).click();
          await terminal.waitFor();
          assert(
            await terminalNode.evaluate((node) => node === document.querySelector('.termpane')),
          );

          phase(
            'header Back from any tab restores the opener, and one Back still works after reload',
          );
          await files.click();
          await page.getByRole('button', { name: 'Back', exact: true }).click();
          await row.waitFor();
          assert(await row.evaluate((element) => document.activeElement === element));
          await row.click();
          await terminal.waitFor();
          await page.reload();
          await terminal.waitFor();
          await page.evaluate(() => history.back());
          await row.waitFor();
          await row.click();
          await terminal.waitFor();
          phase('an unavailable machine keeps the draft without sending again');
          await input.fill('Draft while away');
          // A dialog nobody asked for would take the phone's whole screen when the machine returns.
          await page.evaluate(() => {
            const dialogs = '[role=dialog], [role=alertdialog]';
            const seen = [];
            window.__dialogsSeen = seen;
            new MutationObserver(() => {
              for (const element of document.querySelectorAll(dialogs)) {
                const text = `${element.className}: ${element.ariaLabel ?? ''} ${element.textContent}`;
                if (!seen.includes(text)) seen.push(text);
              }
            }).observe(document.body, { childList: true, subtree: true });
          });
          await peer.restart(async () => {
            await page.waitForFunction(
              () =>
                document.querySelector('.phone-terminal-input button[type=submit]')?.disabled ===
                true,
            );
            assert.equal(await input.inputValue(), 'Draft while away');
          });
          await page.waitForFunction(
            () =>
              document.querySelector('.phone-terminal-input button[type=submit]')?.disabled ===
              false,
          );
          assert.equal(await input.inputValue(), 'Draft while away');
          const receivedDraft = async () =>
            Boolean(
              (await logicalLines(page, id))?.some((line) =>
                line.includes('ECHO:Draft while away'),
              ),
            );
          assert.equal(await receivedDraft(), false);
          assert.deepEqual(await page.evaluate(() => window.__dialogsSeen), []);
          await send.click();
          const recovered = await pollUntil(receivedDraft, 20_000);
          assert(
            recovered,
            JSON.stringify({
              status: await page.locator('.phone-terminal-input__status').allTextContents(),
              output: (await logicalLines(page, id))?.slice(-8),
            }),
          );
          assert.deepEqual(await page.evaluate(() => window.__dialogsSeen), []);

          phase('leave the terminal as wide as a desktop screen for the next viewer');
          await page.setViewportSize({ width: 1440, height: 900 });
          assert(
            await pollUntil(() => page.evaluate((id) => window.__terms[id]?.cols > 80, id), 20_000),
          );
        },
        cloud,
      );
      if (captureOnly) return;
      phase('a phone guest with View sees the existing access control without a composer');
      const cloudCall = async (person, method, path, body) => {
        const response = await fetch(`${cloud.origin}/v2/${path}`, {
          method,
          headers: {
            cookie: cloud.signIn(person.id),
            origin: cloud.origin,
            'content-type': 'application/json',
          },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
        const reply = await response.json();
        assert(reply.ok, `${method} ${path}: ${reply.error}`);
        return reply.value;
      };
      const network = `networks/${owner.network}`;
      const guest = (await cloudCall(owner, 'GET', `${network}/roles`)).find(
        (role) => role.name === 'Guest',
      );
      const person = await cloud.person('Sam');
      const { url } = await cloudCall(owner, 'POST', `${network}/invites`, {
        role: guest.id,
        email: null,
        shares: [{ on: { kind: 'machine', id: remote }, level: 'view', agentsToo: false }],
      });
      const token = new URL(url).pathname.split('/').at(-1);
      await webAccount(
        'compact-editor-guest',
        async ({ page, login }) => {
          await login();
          await cloudCall(person, 'POST', `invites/${token}/answer`, { accept: true });
          await page.setViewportSize({ width: 390, height: 844 });
          await page.getByRole('treeitem', { name: /Compact terminal/ }).click();
          await page.getByRole('button', { name: 'View only', exact: true }).waitFor();
          assert.equal(await page.getByRole('group', { name: 'Terminal keys' }).count(), 0);
          assert.equal(await page.getByRole('textbox', { name: 'Terminal message' }).count(), 0);

          phase('a viewer’s terminal fills the screen, shows no scrollbar and pans by finger');
          const mirror = page.locator('.terminal-grid-scroll--mirror:visible');
          await mirror.waitFor();
          const seen = () =>
            mirror.evaluate((node) => ({
              bottom: Math.round(node.getBoundingClientRect().bottom),
              bars: [node.offsetWidth - node.clientWidth, node.offsetHeight - node.clientHeight],
              hidden: getComputedStyle(node).scrollbarWidth,
              ground: getComputedStyle(node).backgroundColor,
              wider: node.scrollWidth - node.clientWidth,
              left: node.scrollLeft,
              // xterm paints its own ground: it, not the scroller, is what a person sees end.
              ink: Math.round(node.querySelector('.xterm-viewport').getBoundingClientRect().bottom),
            }));
          assert(await pollUntil(async () => (await seen()).wider > 0, 20_000));
          const before = await seen();
          assert.deepEqual(
            [before.bottom, before.ink, before.bars, before.hidden, before.ground],
            [844, 844, [0, 0], 'none', 'rgba(0, 0, 0, 0)'],
          );
          const devtools = await page.context().newCDPSession(page);
          await devtools.send('Emulation.setTouchEmulationEnabled', { enabled: true });
          const finger = (type, x) =>
            devtools.send('Input.dispatchTouchEvent', {
              type,
              touchPoints: x === undefined ? [] : [{ x, y: 400 }],
            });
          await finger('touchStart', 300);
          for (let x = 290; x >= 100; x -= 10) await finger('touchMove', x);
          await finger('touchEnd');
          assert(await pollUntil(async () => (await seen()).left > before.left, 10_000));
          // On the lines themselves, which is where a finger goes, and all the way to the end.
          const screen = await mirror.locator('.xterm-screen').boundingBox();
          for (let swipe = 0; swipe < 8; swipe++) {
            const at = (type, x) =>
              devtools.send('Input.dispatchTouchEvent', {
                type,
                touchPoints: x === undefined ? [] : [{ x, y: Math.round(screen.y + 6) }],
              });
            await at('touchStart', 370);
            for (let x = 350; x >= 30; x -= 20) await at('touchMove', x);
            await at('touchEnd');
          }
          await devtools.detach();
          assert(
            await pollUntil(async () => {
              const { left, wider } = await seen();
              return left >= wider - 1;
            }, 10_000),
            `the right side of the grid is out of reach: ${JSON.stringify(await seen())}`,
          );
          const [access, grid] = [
            await page.locator('.terminal-view-access:visible').boundingBox(),
            await mirror.boundingBox(),
          ];
          assert(access.y + access.height <= grid.y + 0.5, 'View only sits on the terminal');
          if (process.env.CONDUIT_COMPACT_EDITOR_EVIDENCE)
            await page.screenshot({
              path: join(process.env.CONDUIT_COMPACT_EDITOR_EVIDENCE, 'phone-390-viewing.png'),
            });
        },
        cloud,
        'Sam',
      );
    },
    { createCloud: webCloud },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
