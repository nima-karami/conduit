import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { readStyles } from '../../../helpers/styles.ts';
import {
  assert,
  evaluateMain,
  finishScenario,
  launchApp,
  profileDir,
  REPO,
} from '../../harness.mjs';
import { isolatedHome } from '../../helpers/conduit-mcp-helpers.mjs';

const profile = profileDir('long-menu-labels');
const fixture = join(profile, 'fixture.html');

// The stock app lists do not let the fixture supply labels for all three shared controls.
const source = `
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { triggerMenu } from './packages/client/workbench/menu-position.ts';
import { ConfirmDialog } from './packages/client/components/confirm-dialog';
import { ContextMenu } from './packages/client/components/context-menu';
import { SelectField } from './packages/client/components/select-field';

const long = 'DocumentationWorkspace'.repeat(8);

function Fixture() {
  const [value, setValue] = useState('long');
  const [menu, setMenu] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const trigger = useRef(null);
  return (
    <main>
      <div className="set">
        <span className="set__label">Workspace font</span>
        <div className="set__control">
          <SelectField
            ariaLabel="Workspace font"
            value={value}
            onChange={setValue}
            options={[
              { value: 'long', label: long, detail: 'Workspace font' },
              { value: 'system', label: 'System font', detail: 'Default' },
              { value: 'mono', label: 'Monospace' },
            ]}
          />
        </div>
      </div>
      <section className="ns__section" style={{ width: 420 }}>
        <SelectField ariaLabel="Destination window" value="here"
          options={[{ value: 'here', label: 'This window' }]} onChange={() => {}} />
      </section>
      <button ref={trigger} onClick={() => setMenu({
        ...triggerMenu(trigger.current.getBoundingClientRect()),
        items: [
          { label: long, onClick: () => {} },
          { label: long, detail: 'Documentation workspace', onClick: () => {} },
          { label: 'Repository', detail: long, onClick: () => {} },
        ],
      })}>File actions</button>
      {menu && <ContextMenu menu={menu} maxWidth={320} triggerRef={trigger} onClose={() => setMenu(null)} />}
      <button onClick={() => setConfirm(true)}>Remove workspace</button>
      {confirm && <ConfirmDialog state={{
        title: long, message: long, onConfirm: () => {},
      }} onClose={() => setConfirm(false)} />}
    </main>
  );
}
createRoot(document.getElementById('root')).render(<Fixture />);
`;

async function checkMenu(page, { pairedLabelWraps }) {
  const menu = page.getByRole('menu');
  await menu.waitFor();
  const metrics = await menu.evaluate((frame) => {
    const frameBox = frame.getBoundingClientRect();
    const fits = (rect, bounds) =>
      rect.left >= bounds.left - 1 &&
      rect.top >= bounds.top - 1 &&
      rect.right <= bounds.right + 1 &&
      rect.bottom <= bounds.bottom + 1;
    const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const rows = [...frame.querySelectorAll('.ctxmenu__item')].map((row) => {
      const label = row.querySelector('.ctxmenu__label');
      const detail = row.querySelector('.ctxmenu__detail');
      const range = document.createRange();
      range.selectNodeContents(label);
      const lines = [...range.getClientRects()];
      const rowBox = row.getBoundingClientRect();
      return {
        fits:
          fits(rowBox, frameBox) &&
          fits(label.getBoundingClientRect(), rowBox) &&
          (!detail || fits(detail.getBoundingClientRect(), rowBox)),
        lines: new Set(lines.map((line) => line.top)).size,
        hasDetail: detail !== null,
        labelTruncated: label.scrollWidth > label.clientWidth,
        detailTruncated: detail !== null && detail.scrollWidth > detail.clientWidth,
        detailWidth: detail?.clientWidth ?? 0,
        textFits: lines.every((line) => fits(line, rowBox)),
      };
    });
    return { fits: fits(frameBox, viewport), rows };
  });
  assert(metrics.fits, 'Menu must stay inside the viewport');
  assert(
    metrics.rows.length === 3 && metrics.rows.every((row) => row.fits),
    'Every menu row must fit',
  );
  assert(
    metrics.rows[0].lines > 1 && metrics.rows[0].textFits,
    'Long label must wrap inside its row',
  );
  if (pairedLabelWraps) {
    assert(metrics.rows[0].hasDetail, 'The wrapped option must keep its detail');
  } else {
    assert(
      metrics.rows[1].hasDetail && metrics.rows[1].lines === 1,
      'Context label with detail must stay on one line',
    );
    assert(
      !metrics.rows[2].labelTruncated &&
        metrics.rows[2].detailTruncated &&
        metrics.rows[2].detailWidth > 0,
      'A long detail must shrink before truncating the short action label',
    );
  }

  const rows = menu.locator('.ctxmenu__item');
  await page.keyboard.press('Home');
  for (let i = 0; i < metrics.rows.length; i++) {
    const id = await rows.nth(i).getAttribute('id');
    await page.waitForFunction(
      (id) => document.querySelector('[role="menu"]')?.getAttribute('aria-activedescendant') === id,
      id,
    );
    if (i < metrics.rows.length - 1) await page.keyboard.press('ArrowDown');
  }
}

let code = 0;
try {
  writeFileSync(join(profile, 'app.css'), readStyles(join(REPO, 'packages/client/styles.css')));
  copyFileSync(
    join(REPO, 'packages/client/new-session/new-session.css'),
    join(profile, 'new-session.css'),
  );
  writeFileSync(
    fixture,
    '<!doctype html><meta charset="utf-8"><title>Long menu labels</title>' +
      // fixture.css is esbuild's: the styles the bundled components import themselves.
      '<link rel="stylesheet" href="./app.css">' +
      '<link rel="stylesheet" href="./fixture.css">' +
      '<link rel="stylesheet" href="./new-session.css"><div id="root"></div>' +
      '<script defer src="./fixture.js"></script>',
  );
  await build({
    stdin: { contents: source, loader: 'tsx', resolveDir: REPO },
    bundle: true,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: join(profile, 'fixture.js'),
  });
  const { app } = await launchApp({
    userDataDir: profile,
    env: { ...isolatedHome(profile).env, CONDUIT_E2E: '1' },
    openFolder: false,
  });
  const [page] = await Promise.all([
    app.waitForEvent('window'),
    evaluateMain(
      app,
      async ({ BrowserWindow }, path) => {
        const fixtureWindow = new BrowserWindow({
          width: 600,
          height: 560,
          useContentSize: true,
          show: false,
        });
        await fixtureWindow.loadFile(path);
        fixtureWindow.setContentSize(600, 560);
      },
      fixture,
    ),
  ]);
  await page.waitForFunction(() => innerWidth === 600 && innerHeight === 560);
  const trigger = page.getByRole('button', { name: 'Workspace font' });
  await trigger.waitFor();
  assert(
    await page.getByRole('button', { name: 'Destination window' }).evaluate((button) => {
      const column = button.parentElement;
      const style = getComputedStyle(column);
      const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      return button.getBoundingClientRect().width === column.clientWidth - padding;
    }),
    'A select in a column must stretch to the parent width',
  );
  assert(
    await trigger.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const label = button.querySelector('.selectfield__value');
      return (
        innerWidth === 600 &&
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        rect.top >= 0 &&
        rect.bottom <= innerHeight &&
        label.scrollWidth > label.clientWidth &&
        getComputedStyle(label).textOverflow === 'ellipsis'
      );
    }),
    'Long selected value must ellipsize inside the narrow trigger',
  );

  await trigger.click();
  await checkMenu(page, { pairedLabelWraps: true });
  await page.keyboard.press('Enter');
  await trigger.getByText('Monospace').waitFor();
  await page.getByRole('menu').waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: 'File actions' }).click();
  await checkMenu(page, { pairedLabelWraps: false });
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: 'Remove workspace' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.waitFor();
  assert(
    await dialog.evaluate((frame) => {
      const bounds = frame.getBoundingClientRect();
      return (
        [...frame.querySelectorAll('.confirm__title, .confirm__msg')].every((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return [...range.getClientRects()].every(
            (rect) => rect.left >= bounds.left && rect.right <= bounds.right,
          );
        }) &&
        [...frame.querySelectorAll('button')].every((button) => {
          const rect = button.getBoundingClientRect();
          return rect.width > 0 && rect.right <= bounds.right && rect.bottom <= bounds.bottom;
        })
      );
    }),
    'Long confirmation text and both actions must fit in the dialog',
  );
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
