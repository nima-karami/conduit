import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  evaluateMain,
  finishScenario,
  launchApp,
  profileDir,
  removeDir,
} from '../../harness.mjs';
import { isolatedHome } from '../../helpers/conduit-mcp-helpers.mjs';
import { auditTextFit } from '../../visual/text-fit.mjs';

const profile = profileDir('text-fit-detector');
const fixture = join(profile, 'fixture.html');
let code = 0;
try {
  writeFileSync(
    fixture,
    `<!doctype html><meta charset="utf-8">

    <style>
      .layout { display: flex; width: 510px; margin: 20px 0; font: 16px Arial; }
      .panel--sessions { flex: 0 0 180px; overflow: hidden; }
      .session-name { display: block; width: 150px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .shrink-row { width: 600px; }
      .shrinkable { flex: 1 1 auto; width: 300px; min-width: 0; overflow: hidden; }
      .shrinkable .session-name { width: auto; }
      .wide-rival { flex: 0 0 560px; }
      .unshrunk { flex: 1 1 180px; min-width: 0; overflow: hidden; }
      .roomy { width: 330px; flex: none; }
      .overlap-case { position: relative; height: 75px; width: 500px; font: 16px Arial; }
      .overlap-case button { position: absolute; top: 5px; left: 12px; width: 150px; height: 25px; background: transparent; border: 0; }
      .overlap-case span { position: absolute; top: 7px; left: 16px; }
      .cases { display: flex; }
      .cases .overlap-case { width: 210px; }
      .overlap-case .pill { left: 40px; width: 90px; height: 44px; border: 1px solid #333; border-radius: 22px; }
      .overlap-case .frame { position: sticky; top: 0; height: 75px; }
      .overlap-case .sheet { position: absolute; top: 40px; left: 0; width: 200px; height: 34px; background: #fff; }
      .overlap-case .sheet.glass { background: transparent; }
      .overlap-case .sheet span { top: 1px; left: 8px; }
      .real-overflow { width: 40px; white-space: nowrap; overflow: hidden; }
      .reader-only { width: 1px; height: 1px; overflow: hidden; white-space: nowrap; clip-path: inset(50%); }
      .surface { width: 60px; white-space: nowrap; overflow: hidden; }
      svg { display: block; font: 12px Arial; }
      foreignObject div { white-space: nowrap; }
    </style>
    <div class="layout">
      <div class="panel--sessions"><span class="session-name">${'synthetic-session-name-'.repeat(15)}</span></div>
      <div class="roomy">The editor has room for its contents</div>
    </div>
    <div class="layout shrink-row">
      <div class="shrinkable"><span class="session-name">${'synthetic-session-name-'.repeat(15)}</span></div>
      <div class="wide-rival">The editor takes up most of the row</div>
    </div>
    <div class="layout">
      <div class="unshrunk"><span class="session-name">${'synthetic-session-name-'.repeat(15)}</span></div>
      <div class="roomy">The editor has room for its contents</div>
    </div>
    <div class="overlap-case">
      <button inert class="inert-self" aria-label="Inactive action"></button>
      <span class="inert-self-foreground">Setting over an inactive button</span>
    </div>
    <div class="overlap-case">
      <div inert><button class="inert-control" aria-label="Inactive action"></button></div>
      <span class="inert-foreground">Setting in front of the workbench</span>
    </div>
    <div class="overlap-case">
      <button class="live-control" aria-label="Live action"></button>
      <span class="live-foreground">Visible competing control</span>
    </div>
    <div class="cases">
      <div class="overlap-case">
        <button class="pill">Machines</button>
        <div role="dialog" class="sheet"><span class="over-corner">Open</span></div>
      </div>
      <div class="overlap-case">
        <button class="pill">Machines</button>
        <div role="dialog" class="sheet glass"><span class="glass-corner">Open</span></div>
      </div>
      <div class="overlap-case">
        <div class="frame"><button class="pill">Machines</button></div>
        <div role="dialog" class="sheet"><span class="over-frame">Open</span></div>
      </div>
      <div class="overlap-case">
        <div role="dialog" class="sheet"><span class="under-frame">Open</span></div>
        <div class="frame"><button class="pill">Machines</button></div>
      </div>
    </div>
    <div class="reader-only"><span>Words for a screen reader</span></div>
    <div class="surface"><div>A label past the edge of the canvas</div></div>
    <div class="real-overflow">Text planted without space to fit</div>
    <svg width="300" height="60" viewBox="0 0 150 30">
      <foreignObject width="100" height="20"><div class="scaled-fits">A diagram label</div></foreignObject>
    </svg>
    <svg width="300" height="60" viewBox="0 0 150 30">
      <foreignObject width="40" height="20"><div class="scaled-cut">A label wider than its box</div></foreignObject>
    </svg>
  `,
  );
  const { app, cleanup } = await launchApp({
    env: { ...isolatedHome(profile).env, CONDUIT_E2E: '1' },
    userDataDir: profile,
    openFolder: false,
  });
  try {
    const [page] = await Promise.all([
      app.waitForEvent('window'),
      evaluateMain(
        app,
        async ({ BrowserWindow }, path) => {
          const window = new BrowserWindow({ width: 900, height: 720, show: false });
          await window.loadFile(path);
          window.setContentSize(900, 720);
        },
        fixture,
      ),
    ]);
    await page.waitForFunction(() => window.innerWidth >= 600 && window.innerHeight >= 400);
    const findings = await auditTextFit(page);
    const has = (kind, selector) =>
      findings.some((finding) => finding.kind === kind && finding.path.includes(selector));
    assert(
      has('squeezed', '.shrinkable'),
      'A flex item shrunk below its width must be reported even with ellipsis',
    );
    assert(!has('squeezed', '.panel--sessions'), 'A fixed panel must not be reported as squeezed');
    assert(
      !has('squeezed', '.unshrunk'),
      'An item at its flex basis must not be reported as squeezed',
    );
    assert(
      !has('overlap', '.over-frame'),
      'A dialog hides a corner in a frame that is a layer beneath it',
    );
    assert(has('overlap', '.under-frame'), 'A button in a layer above the dialog is reported');
    assert(has('overlap', '.live-foreground'), 'Real overlap must be reported');
    assert(has('clipped', '.real-overflow'), 'Real overflow must be reported');
    assert(!has('clipped', '.scaled-fits'), 'A label that fits its scaled SVG box is not clipped');
    assert(has('clipped', '.scaled-cut'), 'A label wider than its scaled SVG box is clipped');
    assert(!has('clipped', '.reader-only'), 'Words kept for screen readers are not clipped');
    assert(has('clipped', '.surface'), 'A label a surface cuts is clipped');
    const panned = await auditTextFit(page, { pans: '.surface' });
    assert(
      !panned.some(({ path }) => path.includes('.surface')),
      'A label past the edge of a surface one pans is not clipped',
    );
    assert(
      panned.some(({ path }) => path.includes('.real-overflow')),
      'Naming a surface excuses only that surface',
    );
    assert(
      !has('overlap', '.over-corner'),
      'A rounded corner under an opaque dialog is hidden like the rest of its button',
    );
    assert(
      has('overlap', '.glass-corner'),
      'The same corner under a see-through dialog is reported',
    );
    assert(!has('overlap', '.inert-foreground'), 'An inert ancestor must suppress overlap');
    assert(!has('overlap', '.inert-self-foreground'), 'An inert control must suppress overlap');
  } finally {
    await cleanup();
  }
} catch (error) {
  console.error(error);
  code = 1;
} finally {
  await removeDir(profile);
}
await finishScenario(code);
