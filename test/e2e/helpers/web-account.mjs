import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, sep } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  captureFailure,
  evaluateMain,
  launchElectron,
  phase,
  profileDir,
  REPO,
  shutdownApp,
} from '../harness.mjs';
import { isolatedHome } from './conduit-mcp-helpers.mjs';
import { peopleCloud } from './people-cloud.mjs';
import { secureFront } from './secure-front.mjs';
import { still } from './still.mjs';
import { visibleBox } from './visible-box.mjs';

const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
function webAssets(dir, heartbeat, heldAssets) {
  return () => ({
    migrations: [],
    async close() {},
    register(app) {
      app.addHook('onRequest', async ({ url }) => {
        if (url === '/v2/heartbeat') await pause(heartbeat.late);
        for (const [prefix, asset] of heldAssets) {
          if (!url.startsWith(prefix)) continue;
          asset.requested = true;
          await asset.reply;
        }
      });
      for (const path of ['/', '/sign-in', '/join/:code', '/desktop/:id']) {
        app.get(path, (_, reply) =>
          reply.type('text/html').send(readFileSync(join(dir, 'index.html'))),
        );
      }
      for (const file of readdirSync(dir, { recursive: true })) {
        const type = types[extname(file)];
        if (type)
          app.get(`/${file.split(sep).join('/')}`, (_, reply) =>
            reply.type(type).send(readFileSync(join(dir, file))),
          );
      }
    },
  });
}

async function withWebWindow(dir, cloud, name, run) {
  const { env } = isolatedHome(dir);
  let app;
  try {
    cloud.prepareUser(name);
    app = await launchElectron(
      {
        executablePath: createRequire(import.meta.url)('electron'),
        args: [
          `--user-data-dir=${dir}`,
          ...(cloud.front?.switches ?? []),
          join(REPO, 'test/e2e/fixtures/web-window.cjs'),
        ],
        cwd: REPO,
        env: { ...process.env, ...env },
      },
      { settleOpen: false, webClient: true },
    );
    const prepare = async (page) => {
      await page.addInitScript(() => {
        window.__terms = {};
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      page.setDefaultTimeout(25000);
      await still(page);
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        return [cloud.origin, cloud.provider].includes(url.origin) || cloud.front?.previews(url)
          ? route.continue()
          : route.abort();
      });
      return page;
    };
    const newTab = async () => {
      const pending = app.waitForEvent('window', { timeout: 25000 });
      await evaluateMain(app, ({ app }) => {
        app.emit('conduit-open-web-tab');
      });
      const tab = await prepare(await pending);
      await tab.goto(`${cloud.origin}/`);
      return tab;
    };
    const closeTab = async (page) => {
      const window = await app.browserWindow(page);
      // Electron settles the unload. A listener keeps Playwright from also accepting it, and stays:
      // the dialog can be announced after the window is gone.
      page.on('dialog', () => {});
      try {
        return await window.evaluate(
          (win) =>
            new Promise((resolve) => {
              let warned = false;
              win.webContents.once('will-prevent-unload', (event) => {
                warned = true;
                event.preventDefault();
              });
              win.once('closed', () => resolve(warned));
              win.close();
            }),
        );
      } finally {
        await window.dispose();
      }
    };
    await run(await prepare(await app.firstWindow()), newTab, closeTab);
  } catch (error) {
    if (app) await captureFailure();
    throw error;
  } finally {
    await shutdownApp(app);
  }
}

export async function webCloud(dir, { bothProviders = false, installerDir, secure = false } = {}) {
  const web = join(dir, 'client');
  phase('build the production web client and start the loopback Cloud');
  await promisify(execFile)(
    process.execPath,
    ['tools/build/build-network.mjs', 'client', '--out', web],
    { cwd: REPO },
  );
  const front = secure ? await secureFront(dir, web) : undefined;
  const heartbeat = { late: 0 };
  const heldAssets = new Map();
  const cloud = await peopleCloud(
    dir,
    webAssets(web, heartbeat, heldAssets),
    'github',
    bothProviders,
    installerDir,
    front,
  );
  return Object.assign(cloud, {
    front,
    /** A machine learns who may reach it from the answer to its heartbeat. */
    delayHeartbeats(ms) {
      heartbeat.late = ms;
    },
    holdClientAsset(prefix) {
      const { promise: reply, resolve } = Promise.withResolvers();
      const asset = { reply, requested: false };
      heldAssets.set(prefix, asset);
      return {
        requested: () => asset.requested,
        release() {
          heldAssets.delete(prefix);
          resolve();
        },
      };
    },
  });
}

export async function webAccount(label, run, existing, name = 'Owner') {
  const dir = profileDir(label);
  const cloud = existing ?? (await webCloud(dir));
  try {
    await withWebWindow(dir, cloud, name, async (page, newTab, closeTab) => {
      await page.goto(`${cloud.origin}/sign-in`);
      const github = page.getByRole('link', { name: 'Continue with GitHub' });
      const passkey = page.getByRole('button', { name: 'Use a passkey' });
      const login = async () => {
        phase('sign in with the loopback provider');
        await github.click();
        await page.waitForURL(`${cloud.origin}/`);
        await visibleBox(
          page,
          page.getByRole('navigation', { name: 'Dashboard' }),
          'Signed-in Dashboard',
        );
      };
      const account = async () => {
        await page.keyboard.press('ControlOrMeta+,');
        await page.getByRole('button', { name: 'Account', exact: true }).click();
        const region = page.getByRole('region', { name: 'Account', exact: true });
        await visibleBox(page, region.getByText('This device', { exact: true }), 'Current browser');
        return region;
      };
      await run({
        page,
        github,
        passkey,
        login,
        account,
        origin: cloud.origin,
        cloud,
        newTab,
        closeTab,
      });
    });
  } finally {
    if (!existing) await cloud.close();
  }
}
