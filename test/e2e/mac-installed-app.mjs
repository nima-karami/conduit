/**
 * Drives an installed, signed Mac app from outside, for mac-signed-update.mjs. The app that macOS
 * starts after an update gets no flags, so Playwright can't reach it. Node opens its inspector on
 * SIGUSR1, which works on any running copy, so old and new versions are driven the same way.
 */
import { execFileSync } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream';
import { readPsTable } from './helpers/mac-process-helpers.mjs';

export const APP = '/Applications/Conduit Test.app';
export const PROFILE = join(homedir(), 'Library/Application Support/conduit-test');
const EXECUTABLE = join(APP, 'Contents/MacOS/Conduit Test');
const INSPECTOR = 'http://127.0.0.1:9229/json/list';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `check` returns something truthy, and returns it. A throw counts as "not yet". */
export async function waitFor(what, check, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
      last = '';
    } catch (error) {
      last = ` (last error: ${error.message})`;
    }
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${what}${last}`);
    await sleep(200);
  }
}

/** The app's main process. Its helpers run from Contents/Frameworks, so they never match. */
export function mainPids() {
  return readPsTable()
    .filter(({ cmdline }) => cmdline === EXECUTABLE || cmdline.startsWith(`${EXECUTABLE} `))
    .map(({ pid }) => pid);
}

export const isAlive = (pid) => readPsTable().some((row) => row.pid === pid);

export const bundleVersion = () =>
  execFileSync(
    '/usr/libexec/PlistBuddy',
    ['-c', 'Print :CFBundleShortVersionString', join(APP, 'Contents/Info.plist')],
    { encoding: 'utf8' },
  ).trim();

/** The app's own log, oldest first. */
export function appLog() {
  const dir = join(PROFILE, 'logs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((file) => readFileSync(join(dir, file), 'utf8').split('\n'))
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.ts - b.ts);
}

/** Serves whichever release folder `feed.dir` names, as a static update server does. */
export async function serveFeed(port) {
  const feed = { dir: '', requests: [], close: () => server.close() };
  const server = createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).slice(1);
    const known = readdirSync(feed.dir).includes(name);
    feed.requests.push(`${known ? 200 : 404} ${name}`);
    if (!known) {
      response.writeHead(404).end();
      return;
    }
    const file = join(feed.dir, name);
    response.writeHead(200, { 'content-length': statSync(file).size });
    // The updater drops a connection it no longer needs, which is not a failure of this server.
    pipeline(createReadStream(file), response, () => {});
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return feed;
}

async function connectInspector(pid, startedAfter) {
  // Until Node handles it, SIGUSR1 ends the process instead.
  await waitFor(
    `${pid} to log that it is ready`,
    () =>
      appLog().some(
        (r) => r.scope === 'app' && r.message === 'ready' && Date.parse(r.time) >= startedAfter,
      ),
    60_000,
  );
  process.kill(pid, 'SIGUSR1');
  const target = await waitFor(
    `the inspector of ${pid}`,
    async () => (await (await fetch(INSPECTOR)).json())[0],
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error(`No inspector connection to ${pid}`));
  });
  let nextId = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.resolve(message);
    waiting.delete(message.id);
  };
  socket.onclose = () => {
    for (const { reject } of waiting.values()) reject(new Error(`${pid} closed its inspector`));
    waiting.clear();
  };
  const evaluate = (expression) =>
    new Promise((resolve, reject) => {
      nextId += 1;
      waiting.set(nextId, { resolve, reject });
      socket.send(
        JSON.stringify({
          id: nextId,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      );
    }).then(({ result, error }) => {
      const failure = error ?? result.exceptionDetails;
      if (failure) {
        throw new Error(failure.exception?.description ?? failure.text ?? failure.message);
      }
      return result.result.value;
    });
  const detach = () =>
    new Promise((resolve) => {
      socket.addEventListener('close', resolve);
      socket.close();
    });
  return { evaluate, detach };
}

/** Runs in the page: keeps what the host sends, for the checks to read. */
function recordHostMessages() {
  if (window.__update) return;
  const seen = { output: {}, sessions: [], statuses: [] };
  window.__update = seen;
  window.agentDeck.subscribe((message) => {
    if (message.type === 'state') seen.sessions = (message.sessions ?? []).map((s) => s.id);
    if (message.type === 'updateStatus') seen.statuses.push(message.status);
    if (message.type === 'term:data') {
      seen.output[message.sessionId] = (seen.output[message.sessionId] ?? '') + message.data;
    }
  });
  // The first state may have come before this subscription; 'ready' asks for it again.
  window.agentDeck.post({ type: 'ready' });
}

/** Attaches to the copy `pid`, started after the time `startedAfter`, once its window is up. */
export async function attach(pid, startedAfter) {
  const { evaluate, detach } = await connectInspector(pid, startedAfter);
  const inMain = (fn, ...args) =>
    evaluate(`(${fn})(process.mainModule.require('electron'), ...${JSON.stringify(args)})`);
  const inPage = (fn, ...args) =>
    inMain(
      ({ BrowserWindow }, code) =>
        BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code, true),
      `(${fn})(...${JSON.stringify(args)})`,
    );
  await waitFor('the app window', () => inPage(() => Boolean(window.agentDeck)));
  await inPage(recordHostMessages);

  const app = {
    pid,
    /** Needed before the app can exit: Node waits for a connected debugger to leave. */
    detach,
    inMain,
    inPage,
    version: () => inMain(({ app: electronApp }) => electronApp.getVersion()),
    windowCount: () => inMain(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    card: () =>
      inPage(() => {
        const card = document.querySelector('[data-update-toast]');
        return card && { state: card.dataset.updateState, text: card.innerText };
      }),
    sessions: () => inPage(() => window.__update.sessions),
    statuses: () => inPage(() => window.__update.statuses),

    /** A mouse click through Chromium's own input path, so a covered button doesn't count. */
    async click(selector) {
      const point = await waitFor(`${selector} to be clickable`, () =>
        inPage((query) => {
          const element = document.querySelector(query);
          if (!element) return null;
          const box = element.getBoundingClientRect();
          const x = Math.round(box.x + box.width / 2);
          const y = Math.round(box.y + box.height / 2);
          return element.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
        }, selector),
      );
      await inMain(({ BrowserWindow }, at) => {
        const { webContents } = BrowserWindow.getAllWindows()[0];
        const button = { ...at, button: 'left', clickCount: 1 };
        webContents.sendInputEvent({ type: 'mouseMove', ...at });
        webContents.sendInputEvent({ type: 'mouseDown', ...button });
        webContents.sendInputEvent({ type: 'mouseUp', ...button });
      }, point);
    },

    async openShell(path) {
      const before = await app.sessions();
      await inPage(
        (folder) =>
          window.agentDeck.post({ type: 'openRepo', path: folder, agentId: 'shell:bash' }),
        path,
      );
      return waitFor('the new session', async () =>
        (await app.sessions()).find((id) => !before.includes(id)),
      );
    },

    /** The shell prints its own pid. `tag` must be new each time, because history is replayed. */
    async shellPid(sessionId, tag) {
      const output = () => inPage((id) => window.__update.output[id] ?? '', sessionId);
      await waitFor(`the terminal of ${sessionId}`, output);
      await inPage(
        (id, data) => window.agentDeck.post({ type: 'term:input', sessionId: id, data }),
        sessionId,
        `echo ${tag}=$$\r`,
      );
      // The character after the number, because output can arrive split in the middle of it.
      const answer = new RegExp(`${tag}=(\\d+)[^\\d]`);
      const found = await waitFor(`the shell to answer ${tag}`, async () =>
        answer.exec(await output()),
      );
      return Number(found[1]);
    },

    async screenshot(file) {
      const png = await inMain(async ({ BrowserWindow }) => {
        const { webContents } = BrowserWindow.getAllWindows()[0];
        webContents.invalidate();
        // The first capture can be the compositor's previous frame.
        await webContents.capturePage();
        const image = await webContents.capturePage();
        return image.toPNG().toString('base64');
      });
      writeFileSync(file, Buffer.from(png, 'base64'));
    },
  };
  return app;
}

/** Opens the installed app the way Finder does, with no flags, and attaches to it. */
export async function openInstalledApp() {
  const startedAfter = Date.now();
  execFileSync('open', ['-a', APP]);
  const [pid] = await waitFor('the app to start', () => {
    const pids = mainPids();
    return pids.length > 0 && pids;
  });
  return attach(pid, startedAfter);
}
