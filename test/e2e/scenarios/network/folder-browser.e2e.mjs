/**
 * folder-browser: choosing a folder on another machine from the New agent dialog, with a real mouse
 * and keyboard, then starting an agent there (Network core §2.9). A failure keeps the last list on
 * screen and says which one it was. Windows roots and a folder that takes too long are component
 * tests: this scenario's second engine shares the runner's disk.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, logicalLines, phase, pollUntil } from '../../harness.mjs';
import { machineOption } from '../../helpers/machine-option.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const WAIT = 20_000;
const JAPANESE = '東京 team';
const SPACED = 'my notes';
const MANY = 'large listing';
const WINDOWS = process.platform === 'win32';
/** A shell every machine of that system has, and what prints the folder it is in. */
const SHELL = WINDOWS ? { name: 'Command Prompt', where: 'cd' } : { name: 'sh', where: 'pwd -P' };

/** Modes don't shut a folder on Windows: a rule for Everyone (S-1-1-0) does. */
function setLocked(folder, locked) {
  if (!WINDOWS) return chmodSync(folder, locked ? 0o000 : 0o700);
  const rule = locked ? ['/deny', '*S-1-1-0:(RD)'] : ['/remove:d', '*S-1-1-0'];
  execFileSync('icacls', [folder, ...rule], { windowsHide: true });
}

function makeFolders(home) {
  for (const name of [JAPANESE, SPACED, 'doomed', 'locked', '.hidden', 'work'])
    mkdirSync(join(home, name), { recursive: true });
  mkdirSync(join(home, 'work', 'shop'));
  symlinkSync(join(home, 'work'), join(home, 'link to work'));
  setLocked(join(home, 'locked'), true);
  const parent = join(home, MANY);
  mkdirSync(parent);
  for (let index = 0; index < 1000; index++)
    mkdirSync(join(parent, `sample-${String(index).padStart(4, '0')}`));
}

async function browseRemoteFolders() {
  return twoEngines(
    'folder-browser',
    async ({ page, home, peer, bName, directory, remote }) => {
      try {
        phase('choose the machine and browse');
        await page
          .getByRole('radiogroup', { name: 'View', exact: true })
          .getByRole('radio', { name: 'Editor', exact: true })
          .click();
        await observeTerminals(page);
        const dialog = page.getByRole('dialog', { name: 'New agent' });
        const browser = page.getByRole('dialog', { name: 'Choose a folder' });
        const browse = async () => {
          await page.getByRole('button', { name: 'New agent', exact: true }).click();
          await dialog.getByRole('button', { name: 'Machine', exact: true }).click();
          await machineOption(page, bName).click();
          await dialog.getByRole('button', { name: 'Browse', exact: true }).click();
        };
        await browse();
        await page.keyboard.press('~');
        const earlyPath = browser.getByRole('textbox', { name: 'Folder path' });
        await earlyPath.waitFor();
        assert.equal(await earlyPath.inputValue(), '~');
        await earlyPath.press('Enter');
        await earlyPath.waitFor({ state: 'hidden' });

        const row = (name) => browser.getByRole('option', { name, exact: true });
        const chosen = browser.locator('.fb__chosen');
        const chosenPath = async () => (await chosen.getAttribute('title')) ?? '';
        const chosenIs = async (path) =>
          assert(
            await pollUntil(async () => (await chosenPath()) === path, WAIT, 50),
            `Expected ${path}, the browser shows ${await chosenPath()}`,
          );
        const openPath = async (path) => {
          await browser.getByRole('listbox').press('ControlOrMeta+l');
          const field = browser.getByRole('textbox', { name: 'Folder path' });
          await field.press('ControlOrMeta+a');
          await page.keyboard.insertText(path);
          await page.keyboard.press('Enter');
        };
        await row(JAPANESE).waitFor({ state: 'visible' });
        const original = await chosenPath();
        assert.equal(realpathSync(original), realpathSync(home), 'The browser should open at Home');

        phase('show the first names in a real directory of 1,000 folders');
        // The requirement: the machine sends the names within 300 ms (network core spec).
        await peer.c2.call('workbench.open', { client: 'speed' });
        const askedAt = performance.now();
        const sent = await peer.c2.call('workbench.call', {
          client: 'speed',
          call: 'folders.list',
          args: [{ path: join(home, MANY), hidden: false }],
        });
        const sentMs = performance.now() - askedAt;
        console.log(`The machine sent the folder names in ${sentMs.toFixed(1)} ms`);
        const record = (file, ms) => {
          const dir = process.env.E2E_ARTIFACT_DIR;
          if (!dir) return;
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, file), `${ms.toFixed(1)}\n`);
        };
        record('folder-names-sent-ms.txt', sentMs);
        assert.equal(sent.value?.entries.length, 1000, JSON.stringify(sent).slice(0, 200));
        assert(sentMs <= 300, `The machine took ${sentMs.toFixed(1)} ms to send the names`);
        const large = row(MANY);
        await large.evaluate((element) => {
          element.addEventListener(
            'dblclick',
            () => {
              const started = performance.now();
              const list = element.closest('[role="listbox"]');
              const observer = new MutationObserver(() => {
                if (
                  !Array.from(list.querySelectorAll('[role="option"]')).some((option) =>
                    option.textContent.startsWith('sample-0000'),
                  )
                )
                  return;
                window.__folderFirstNamesMs = performance.now() - started;
                observer.disconnect();
              });
              observer.observe(list, { childList: true, subtree: true, characterData: true });
            },
            { capture: true, once: true },
          );
        });
        await large.dblclick();
        await row('sample-0000').waitFor();
        const firstNamesMs = await page.evaluate(() => window.__folderFirstNamesMs);
        assert(typeof firstNamesMs === 'number', 'Did not measure the first names');
        console.log(`First folder names: ${firstNamesMs.toFixed(1)} ms`);
        record('first-folder-names-ms.txt', firstNamesMs);
        // Double-click to names adds the way there and back through the relay and the paint, on a
        // shared runner. Past a second a person no longer feels the folder opened when asked.
        assert(firstNamesMs <= 1000, `The first names took ${firstNamesMs.toFixed(1)} ms`);
        await openPath('~');
        await row(JAPANESE).waitFor({ state: 'visible' });

        const startSelected = async (expected) => {
          const before = new Set(
            (await peer.c2.call('events.subscribe')).sessions.map(({ id }) => id),
          );
          await browser.getByRole('button', { name: 'Choose', exact: true }).click();
          assert.equal(await dialog.locator('.ns-folder').getAttribute('data-folder'), expected);
          await dialog.getByRole('button', { name: 'Agent', exact: true }).click();
          await page.getByRole('menuitem', { name: SHELL.name, exact: true }).click();
          await dialog.getByRole('button', { name: 'Start', exact: true }).click();
          await dialog.waitFor({ state: 'hidden' });
          const session = await pollUntil(
            async () =>
              (await peer.c2.call('events.subscribe')).sessions.find(({ id }) => !before.has(id)),
            WAIT,
          );
          assert(session, `No agent started in ${expected}`);
          const physical = realpathSync(expected);
          assert.equal(realpathSync(session.home), physical);
          const qualified = `machine:${remote}:${session.id}`;
          // The agent shown before stays up until this one is listed, and a click would take it.
          const shown = () =>
            page.evaluate((id) => !!window.__terms?.[id]?.element?.checkVisibility(), qualified);
          assert(await pollUntil(shown, WAIT), 'The new agent’s terminal never showed');
          await page.locator('.xterm:visible').click();
          await page.keyboard.insertText(SHELL.where);
          await page.keyboard.press('Enter');
          assert(
            await pollUntil(
              async () =>
                (await logicalLines(page, qualified))?.some((line) => line.trim() === physical),
              WAIT,
            ),
            `The terminal did not run in ${physical}`,
          );
        };

        phase('a missing folder leaves the list as it was');
        await openPath(join(original, 'deleted'));
        const message = await browser.locator('.fb-notice__text').innerText();
        assert.deepEqual(
          {
            previousFolder: (await chosenPath()) === original,
            siblingVisible: await row(JAPANESE).isVisible(),
            specificError: message,
          },
          { previousFolder: true, siblingVisible: true, specificError: 'deleted is gone' },
          `A missing folder should leave the previous directory usable. Received “${message}”`,
        );
        await page.keyboard.press('Escape');

        phase('mouse, then keyboard without losing focus');
        await row('work').dblclick();
        await chosenIs(join(original, 'work'));
        await row('shop').click();
        await chosenIs(join(original, 'work', 'shop'));
        await page.keyboard.press('Backspace');
        await row(SPACED).waitFor({ state: 'visible' });
        await page.keyboard.type('my');
        await chosenIs(join(original, SPACED));
        await page.keyboard.press('Enter');
        await browser.getByText('No folders here', { exact: true }).first().waitFor();
        await page.keyboard.press('ArrowLeft');
        await row(JAPANESE).dblclick();
        await chosenIs(join(original, JAPANESE));
        await browser.getByRole('button', { name: 'Go up', exact: true }).click();

        phase('a link opens, and a typed ~ is that machine’s home');
        await row('link to work').dblclick();
        await row('shop').waitFor({ state: 'visible' });
        assert.equal(realpathSync(await chosenPath()), realpathSync(join(home, 'work')));
        await startSelected(await chosenPath());
        // Said by the machine itself first: it tells a start it never noted from a late answer.
        const recalled = await peer.c2.call('workbench.call', {
          client: 'speed',
          call: 'folders.recent',
          args: [],
        });
        assert.equal(
          realpathSync(recalled.value?.last ?? home),
          realpathSync(join(home, 'work')),
          `The machine's last folder: ${JSON.stringify(recalled)}`,
        );
        await browse();
        await row('shop').waitFor({ state: 'visible' });
        await openPath('~');
        await row(JAPANESE).waitFor({ state: 'visible' });

        phase('hidden folders, a refused one and one removed meanwhile');
        assert.equal(await row('.hidden').count(), 0, 'Hidden folders start hidden');
        await browser.getByRole('button', { name: 'Show hidden folders' }).click();
        await row('.hidden').waitFor({ state: 'visible' });
        // Locator.click waits for an enabled row. Try the actual pointer on the disabled row.
        const locked = row('locked');
        await locked.scrollIntoViewIfNeeded();
        const bounds = await locked.boundingBox();
        assert(bounds, 'The refused folder must be visible');
        await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        assert.equal(await row('locked').getAttribute('aria-disabled'), 'true');
        assert.equal(await chosenPath(), original, 'A refused folder can’t be chosen');
        rmSync(join(home, 'doomed'), { recursive: true });
        await row('doomed').dblclick();
        await browser.getByText('doomed is gone', { exact: true }).first().waitFor();
        await row('doomed').waitFor({ state: 'detached' });

        phase('make a folder and start there');
        await browser.getByRole('button', { name: 'New folder', exact: true }).click();
        await browser.getByRole('textbox', { name: 'New folder name' }).waitFor();
        await page.keyboard.insertText('新しい app');
        await page.keyboard.press('Enter');
        const made = join(original, '新しい app');
        await chosenIs(made);
        await startSelected(made);

        phase('add a folder to that agent, take it off, undo, and make it the home');
        const agent = async () => {
          const { sessions } = await peer.c2.call('events.subscribe');
          return sessions.find(({ home: at }) =>
            [made, join(original, JAPANESE)].some((own) => realpathSync(at) === realpathSync(own)),
          );
        };
        const section = (name) => page.locator(`.files__collapse[aria-label$=" ${name}"]`);
        const menu = async (name, item) => {
          await section(name).click({ button: 'right' });
          await page.getByRole('menuitem', { name: item, exact: true }).click();
        };
        if (!(await section('新しい app').isVisible()))
          await page.getByRole('button', { name: /^Files/ }).click();
        await menu('新しい app', 'Add folder…');
        await browser.getByRole('listbox').waitFor();
        await openPath(join(original, JAPANESE));
        await chosenIs(join(original, JAPANESE));
        await browser.getByRole('button', { name: 'Choose', exact: true }).click();
        await page
          .getByRole('dialog', { name: 'Add folder' })
          .getByRole('button', { name: 'Add folder', exact: true })
          .click();
        await section(JAPANESE).waitFor();
        assert.equal((await agent()).roots?.length, 1, 'The machine should have the folder');
        await menu(JAPANESE, 'Remove from session');
        await section(JAPANESE).waitFor({ state: 'detached' });
        assert.equal((await agent()).roots?.length ?? 0, 0, 'The machine should have let it go');
        await page.getByRole('button', { name: 'Undo', exact: true }).click();
        await section(JAPANESE).waitFor();
        await menu(JAPANESE, 'Make home');
        const moved = async () =>
          realpathSync((await agent()).home) === realpathSync(join(original, JAPANESE));
        assert(await pollUntil(moved, WAIT), 'The machine should have the new home');
        // Deleted while the machine is away, below.
        await menu(JAPANESE, 'Add folder…');
        await browser.getByRole('listbox').waitFor();
        await openPath(join(original, SPACED));
        await chosenIs(join(original, SPACED));
        await browser.getByRole('button', { name: 'Choose', exact: true }).click();
        await page
          .getByRole('dialog', { name: 'Add folder' })
          .getByRole('button', { name: 'Add folder', exact: true })
          .click();
        await section(SPACED).waitFor();

        phase('keep the last list while offline and recover when the machine returns');
        await browse();
        const rows = browser.getByRole('option');
        await browser.getByRole('button', { name: 'Go up', exact: true }).click();
        await row('新しい app').waitFor({ state: 'visible' });
        const before = await rows.count();
        const newName = 'created while offline';
        await peer.restart(async () => {
          // The listing stays usable for reading after the Cloud marks the Engine offline.
          assert(
            await pollUntil(
              async () => (await directory()).machines.some((m) => m.id === remote && !m.online),
              65000,
              1000,
            ),
            'The directory should mark the stopped Engine offline',
          );
          await browser.getByText(`${bName} is offline`, { exact: true }).first().waitFor();
          assert.equal(await rows.count(), before, 'The last list stays while the machine is away');
          assert(await browser.getByRole('button', { name: 'Choose', exact: true }).isDisabled());
          mkdirSync(join(home, newName));
          rmSync(join(home, SPACED), { recursive: true });
        });
        await row(newName).waitFor();
        assert(await browser.getByRole('button', { name: 'Choose', exact: true }).isEnabled());

        phase('locate a folder that is gone from the other machine');
        await browser.getByRole('button', { name: 'Cancel', exact: true }).click();
        await browser.waitFor({ state: 'hidden' });
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        await page
          .getByRole('group', { name: `${SPACED}, not found` })
          .getByRole('button', { name: 'Locate…', exact: true })
          .click();
        await browser.getByRole('listbox').waitFor();
        await openPath(join(original, newName));
        await chosenIs(join(original, newName));
        await browser.getByRole('button', { name: 'Choose', exact: true }).click();
        await page
          .getByRole('dialog', { name: 'Use this folder' })
          .getByRole('button', { name: 'Use this folder', exact: true })
          .click();
        await section(newName).waitFor();
        const folders = (await agent()).roots.map((root) => root.split(/[\\/]/).at(-1));
        assert(folders.includes(newName) && !folders.includes(SPACED), folders.join(', '));
      } finally {
        setLocked(join(home, 'locked'), false);
      }
    },
    { prepareHome: makeFolders },
  );
}

let code = 0;
try {
  await browseRemoteFolders();
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
