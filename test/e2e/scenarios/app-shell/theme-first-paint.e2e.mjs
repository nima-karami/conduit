/**
 * theme-first-paint — the persisted theme must be on <html> from the renderer's FIRST commit.
 *
 * The renderer used to boot on DEFAULT_SETTINGS and only learn the real theme when the host's
 * `state` message landed, so every launch painted the defaults first and
 * snapped to the user's look a beat later (reported as "a flash of another theme on launch").
 * The fix hands the persisted settings to the renderer synchronously (preload → sendSync), so
 * there is never a frame carrying the wrong theme.
 *
 * Real-app only: the whole seam is preload ↔ main, which the mock preview can't exercise.
 * A `page.reload()` re-runs preload + renderer against the live host — the same boot path as a
 * cold launch, and the only one a scenario can instrument from the start (the app is already
 * loaded by the time Playwright hands us the first window).
 *
 * The assertion is a MutationObserver installed before any page script: it records every
 * look the document is given, in order. Only the persisted one ⇒ no wrong frame.
 */

import { assert, closeApp, runScenario } from '../../harness.mjs';

runScenario('theme-first-paint', async ({ app, page, log }) => {
  // Persist a colour that is not the default over the real settings channel — the same `updateSettings` the Appearance
  // controls send, so the host coerces, writes settings.json and broadcasts it back. (Driving
  // the command palette instead needs keyboard focus, which the hidden E2E window doesn't
  // reliably hold; a manual data-theme poke would just be overwritten by the settings effect.)
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        // Read the live settings off the host's own `state` (re-requested with `ready`) rather
        // than the bridge value under test, so the setup can't lean on what it's asserting.
        const off = window.agentDeck.subscribe((m) => {
          if (m.type !== 'state') return;
          off();
          window.agentDeck.post({
            type: 'updateSettings',
            settings: { ...m.settings, themeOptions: { liquid: { colour: 'ember' } } },
          });
          resolve();
        });
        window.agentDeck.post({ type: 'ready' });
      }),
  );
  await page.waitForFunction(() => document.documentElement.dataset.optColour === 'ember', null, {
    timeout: 10000,
  });
  log('picked Ember ✓');

  await page.addInitScript(() => {
    window.__looks = [];
    const observe = () => {
      const root = document.documentElement;
      const record = () => {
        const { theme, family, ground, optColour } = root.dataset;
        if (!theme) return;
        const look = [theme, family, ground, optColour].join('/');
        if (window.__looks.at(-1) !== look) window.__looks.push(look);
      };
      record();
      new MutationObserver(record).observe(root, { attributes: true });
    };
    // documentElement exists by the time an init script runs in practice; the fallback keeps
    // the scenario honest (a missed observer would read as a spurious PASS) rather than lucky.
    if (document.documentElement) observe();
    else document.addEventListener('readystatechange', observe, { once: true });
  });

  await page.reload();
  await page.waitForFunction(() => !!window.agentDeck, null, { timeout: 20000 });
  await page.locator('.topbar').first().waitFor({ state: 'attached', timeout: 20000 });
  await page.evaluate(() => {
    window.__themeStateReceived = false;
    const off = window.agentDeck.subscribe((message) => {
      if (message.type !== 'state') return;
      off();
      window.__themeStateReceived = true;
    });
    window.agentDeck.post({ type: 'ready' });
  });
  await page.waitForFunction(() => window.__themeStateReceived, null, { timeout: 5000 });

  const looks = await page.evaluate(() => window.__looks);
  log(`looks after reload: ${JSON.stringify(looks)}`);
  assert(
    looks.length === 1 && looks[0] === 'liquid-night/liquid/scene/ember',
    `the first commit must carry the persisted look and keep it, got ${JSON.stringify(looks)}`,
  );
  log('no wrong-look frame on boot ✓');

  await closeApp(app, page);
});
