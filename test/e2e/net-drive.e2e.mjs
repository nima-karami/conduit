import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { until } from './conduit-mcp-helpers.mjs';
import { assert, cleanupProfiles, finishScenario, launchApp, makeLog, phase } from './harness.mjs';
import {
  LinkProxy,
  linkView,
  networkState,
  pairServers,
  readAudit,
  startServerPair,
} from './net-helpers.mjs';

const log = makeLog('net-drive');
const WAIT_MS = 15_000;
const ECHO_AGENT = 'e2e-echo';

async function setCapability(server, params) {
  const state = await networkState(server);
  const link = state.links.find((row) => row.machineId === params.machineId);
  assert(link, 'link is present');
  return server.c2.call('link.setCapability', { ...params, expectedToken: link.editToken });
}
async function eventually(what, check) {
  assert(await until(check, WAIT_MS), `timed out waiting for: ${what}`);
}
/** The fault a call rejected with, or null when it succeeded. */
async function faultOf(promise) {
  try {
    await promise;
    return null;
  } catch (error) {
    return String(error);
  }
}
function echoed(a, viewId, text) {
  return a.c2.events.some(
    (e) => e.type === 'remote.data' && e.data.viewId === viewId && e.data.data.includes(text),
  );
}
function dumpServerLog(server) {
  const file = join(server.userData, 'server.log');
  if (existsSync(file))
    log(`${server.label} server.log tail:\n`, readFileSync(file, 'utf8').slice(-8000));
  log(
    `${server.label} drive audit:\n`,
    readAudit(server.userData)
      .map((e) => JSON.stringify(e))
      .join('\n'),
  );
}

async function run() {
  let pair;
  let proxy;
  let launched;
  try {
    phase('1. pair servers and route the link through a loopback proxy');
    pair = await startServerPair({ electronProfile: true });
    const { a, b } = pair;
    const { aId, bId } = await pairServers(a, b);
    await b.c2.call('link.setAddresses', { machineId: aId, addresses: ['127.0.0.1:1'] });
    await b.restart();
    const listen = (await networkState(b)).listening[0];
    assert(listen?.startsWith('127.0.0.1:'), `B listener: ${listen}`);
    proxy = new LinkProxy({
      host: '127.0.0.1',
      port: Number(listen.slice(listen.lastIndexOf(':') + 1)),
    });
    const address = await proxy.listen();
    await a.c2.call('link.setAddresses', { machineId: bId, addresses: [address] });
    await eventually(
      'link through proxy',
      () => proxy.pairs.size > 0 && linkView(a.c2, bId).then((l) => l?.state === 'up'),
    );

    const { sessionId: echo } = await b.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: b.work,
    });
    b.c2.notify('term.resize', { sessionId: echo, cols: 100, rows: 30 });
    const started = await b.c2.call('sessions.start', { sessionId: echo });
    assert(started.ok, `echo start: ${JSON.stringify(started)}`);
    // The program prints its ready line after spawn, so an attach can beat it: retry the attach.
    let view;
    await eventually('echo attached with its ready line', async () => {
      view = await a.c2.call('remote.attach', { machineId: bId, sessionId: echo });
      if (view.firstPaint.includes('E2E-READY')) return true;
      await a.c2.call('remote.detach', { viewId: view.viewId });
      return false;
    });

    phase('2. drive is off by default and A cannot type into B');
    const bSeesA = await linkView(b.c2, aId);
    assert(bSeesA?.capabilities.drive === false, `B's record of A: ${JSON.stringify(bSeesA)}`);
    const aSeesB = await linkView(a.c2, bId);
    assert(aSeesB?.peerCapabilities.drive === false, `A's view of B: ${JSON.stringify(aSeesB)}`);
    let fault = await faultOf(
      a.c2.call('remote.input', { machineId: bId, sessionId: echo, data: 'refused\r' }),
    );
    assert(fault?.includes('capability_off'), `remote.input while off: ${fault}`);
    fault = await faultOf(
      a.c2.call('remote.open', { machineId: bId, agentId: ECHO_AGENT, folder: b.work }),
    );
    assert(fault?.includes('capability_off'), `remote.open while off: ${fault}`);
    assert(!echoed(a, view.viewId, 'ECHO:refused'), 'echo received refused input');

    phase('3. B enables drive; A types and B echoes');
    launched = await launchApp({ userDataDir: b.userData, openFolder: false });
    const { page } = launched;
    await page.locator('.footbtn[title^="Settings"]').click();
    const settings = page.getByRole('region', { name: 'Settings', exact: true });
    await settings.getByRole('button', { name: 'Links', exact: true }).click();
    await settings.getByRole('button', { name: `${bSeesA.name}, connected`, exact: true }).click();
    await page
      .locator('.link-page')
      .getByRole('button', { name: 'Permissions', exact: true })
      .click();
    const drive = settings.getByRole('switch', {
      name: `Let agents from ${bSeesA.name} type into sessions on this computer`,
      exact: true,
    });
    await drive.click();
    await eventually('B drive capability seen by A', () =>
      linkView(a.c2, bId).then((l) => l?.peerCapabilities.drive === true),
    );
    await a.c2.call('remote.input', { machineId: bId, sessionId: echo, data: 'ping\r' });
    await eventually('ECHO:ping forwarded', () => echoed(a, view.viewId, 'ECHO:ping'));

    phase('4. remote resize reaches B');
    // The PTY's own size is the observable: lastSize only moves on an hc size event, and Node on
    // Windows fires no stdout 'resize' for a line-mode reader under ConPTY, so the program reports
    // its console size when asked.
    await a.c2.call('remote.resize', {
      machineId: bId,
      sessionId: echo,
      viewId: view.viewId,
      cols: 120,
      rows: 40,
      claim: true,
    });
    let askedAt = 0;
    await eventually('B PTY resized to 120x40', async () => {
      if (echoed(a, view.viewId, 'SIZE:120x40')) return true;
      if (Date.now() - askedAt > 500) {
        askedAt = Date.now();
        await a.c2.call('remote.input', { machineId: bId, sessionId: echo, data: 'size\r' });
      }
      return false;
    }).catch((error) => {
      const sizes = a.c2.events
        .filter((e) => e.type === 'remote.data' && e.data.viewId === view.viewId)
        .map((e) => e.data.data)
        .join('')
        .match(/SIZE:[^\r\n]*/g);
      log('size replies seen:', JSON.stringify(sizes));
      throw error;
    });

    phase('5. input during a cut is refused and never delivered after resume');
    proxy.pause();
    proxy.cut();
    await eventually('link down', () => linkView(a.c2, bId).then((l) => l?.state === 'down'));
    fault = await faultOf(
      a.c2.call('remote.input', { machineId: bId, sessionId: echo, data: 'cut-input\r' }),
    );
    assert(fault?.includes('peer_unreachable'), `remote.input during cut: ${fault}`);
    proxy.resume();
    await eventually('link reconnected', () => linkView(a.c2, bId).then((l) => l?.state === 'up'));
    await a.c2.call('remote.input', { machineId: bId, sessionId: echo, data: 'after-resume\r' });
    await eventually('ECHO:after-resume forwarded', () =>
      echoed(a, view.viewId, 'ECHO:after-resume'),
    );
    assert(!echoed(a, view.viewId, 'ECHO:cut-input'), 'input sent during the cut reached B');

    phase('6. B turns drive off; the next remote input is refused');
    await drive.focus();
    await page.keyboard.press('Space');
    await eventually('B drive capability off seen by A', () =>
      linkView(a.c2, bId).then((l) => l?.peerCapabilities.drive === false),
    );
    fault = await faultOf(
      a.c2.call('remote.input', { machineId: bId, sessionId: echo, data: 'after-off\r' }),
    );
    assert(fault?.includes('capability_off'), `remote.input after off: ${fault}`);

    phase('7. drive back on; remote open and close');
    await setCapability(b, { machineId: aId, capability: 'drive', on: true });
    await eventually('B drive capability on again', () =>
      linkView(a.c2, bId).then((l) => l?.peerCapabilities.drive === true),
    );
    const opened = await a.c2.call('remote.open', {
      machineId: bId,
      agentId: ECHO_AGENT,
      folder: b.work,
    });
    const inSnapshot = async (id) =>
      (await linkView(a.c2, bId))?.snapshot?.sessions.some((s) => s.sessionId === id) ?? false;
    await eventually('remote-opened session in A snapshot', () => inSnapshot(opened.sessionId));
    await a.c2.call('remote.close', { machineId: bId, sessionId: opened.sessionId });
    await eventually(
      'remote-closed session gone from A snapshot',
      async () => !(await inSnapshot(opened.sessionId)),
    );

    phase("8. B's own refusal: input that reaches B while its drive is off is never echoed");
    // A still believes B allows drive: B's caps frame is held behind the pause, so A's input
    // crosses the link and B has to refuse it on its own record.
    const marker = `B-OFF-${Date.now().toString(36)}`;
    proxy.pause();
    await setCapability(b, { machineId: aId, capability: 'drive', on: false });
    assert(
      (await linkView(a.c2, bId))?.peerCapabilities.drive === true,
      'A saw B drive off while the link was paused',
    );
    await a.c2.call('remote.input', { machineId: bId, sessionId: echo, data: `${marker}\r` });
    proxy.resume();
    await new Promise((r) => setTimeout(r, 3_000));
    assert(!echoed(a, view.viewId, `ECHO:${marker}`), 'B echoed input while its drive was off');
    const refused = readAudit(b.userData).filter((e) => e.kind === 'drive.refused');
    assert(
      refused.length > 0,
      `B audit has no drive.refused: ${JSON.stringify(readAudit(b.userData))}`,
    );
    assert(
      !JSON.stringify(readAudit(b.userData)).includes(marker),
      'the refused input text reached the audit log',
    );
  } catch (error) {
    for (const server of [pair?.a, pair?.b]) if (server) dumpServerLog(server);
    if (proxy?.errors.length) log('proxy errors:', proxy.errors);
    throw error;
  } finally {
    try {
      await cleanupProfiles({ app: launched, server: pair?.b }, { server: pair?.a });
    } finally {
      await proxy?.close();
    }
  }
}

let code = 0;
try {
  await run();
  log('PASS ✓');
} catch (error) {
  code = error?.name === 'AssertionError' ? 1 : 2;
  log('FAIL ✗', error?.stack || error?.message || String(error));
}
await finishScenario(code);
