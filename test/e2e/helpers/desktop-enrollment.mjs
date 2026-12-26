import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateMain, pollUntil } from '../harness.mjs';
import { patchMain } from '../main-process-patch.mjs';
import { pathWith } from './conduit-mcp-helpers.mjs';
import { installSignInBrowser } from './sign-in-browser.mjs';

const packaged = Boolean(process.env.CONDUIT_E2E_PACKAGED_APP);

/**
 * What a Desktop needs at launch to be signed in from a scenario. A package is never patched: it
 * opens the browser through `xdg-open` on its PATH and keeps its device key in the session's
 * keyring, which the packaged proof makes private (tools/verification/packaged-network-core.mjs).
 */
export function signInLaunch(userData) {
  if (!packaged) return { env: {}, extraArgs: [] };
  const bin = join(userData, 'system-bin');
  const opened = join(userData, 'opened-in-browser');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$1" >> "${opened}"\n`, {
    mode: 0o755,
  });
  return {
    env: pathWith(bin),
    extraArgs: ['--password-store=gnome-libsecret'],
    opened,
  };
}

function readOpened(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

/** Choose Sign in on a signed-out Desktop and keep the request it would open a browser with. */
export async function startDesktopSignIn({ app, page }, origin, { opened }) {
  const status = () => page.evaluate(() => window.agentDeck.network.invoke({ op: 'status' }));
  assert.equal((await status()).value.state, 'signed-out');
  if (!opened) await patchMain(app, installSignInBrowser, origin);
  const codeBox = page.getByRole('textbox', { name: 'Code from the browser', exact: true });
  let id;
  try {
    await page.getByRole('button', { name: 'You', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Sign in', exact: true }).click();
    await codeBox.waitFor().catch(async (error) => {
      // A slow start and a failed one look alike here.
      console.log(`[desktop-sign-in] no code box: ${JSON.stringify((await status()).value)}`);
      throw error;
    });
  } finally {
    if (!opened) id = await evaluateMain(app, () => globalThis.__conduitSignIn.restore());
  }
  if (opened) {
    const request = new RegExp(`^${origin}/desktop/([a-f0-9-]{36})`, 'm');
    id = await pollUntil(() => readOpened(opened).match(request)?.[1], 10_000);
  }
  assert(id, 'Desktop did not start browser sign-in');
  return { id, codeBox, status };
}
