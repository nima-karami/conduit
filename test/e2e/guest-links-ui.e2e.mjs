import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_VERSION } from './auto-resume-helpers.mjs';
import { c2Auth } from './c2-auth.mjs';
import { C2 } from './c2-peer.mjs';
import { callTool, fakeAgentProfile, openFake, tapMcp, until } from './conduit-mcp-helpers.mjs';
import { attemptDir } from './failure-artifacts.mjs';
import {
  assert,
  launchApp,
  phase,
  pollUntil,
  profileDir,
  runScenario,
  showRightView,
} from './harness.mjs';
import { SERVER_PROTOCOL_GENERATION, teardownNames } from './harness-server-teardown.mjs';

const scenario = 'guest-links-ui';
const timeout = 20_000;
const payload = Buffer.from([0, 255, 13, 128, 45]);
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/WioAAAAASUVORK5CYII=',
  'base64',
);

async function guestPort() {
  const listen = (server, port) =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve(server.address().port));
    });
  const close = (server) => new Promise((resolve) => server.close(() => resolve()));
  for (let attempt = 0; attempt < 10; attempt++) {
    const link = createServer();
    const pairing = createServer();
    try {
      const port = await listen(link, 0);
      if (port === 65535) continue;
      await listen(pairing, port + 1);
      return port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    } finally {
      await Promise.all([close(link), close(pairing)]);
    }
  }
  throw new Error('No adjacent ephemeral ports available for guest pairing');
}

function settings(dir) {
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ version: 1, settings: { machinesUi: true, conduitMcp: true } }),
  );
}

async function connect(dir) {
  const { serverEndpoint } = teardownNames(dir, process.platform, tmpdir());
  let client;
  const ok = await pollUntil(
    async () => {
      try {
        client = await C2.open(serverEndpoint);
        await client.call('hello', {
          appVersion: APP_VERSION,
          generation: SERVER_PROTOCOL_GENERATION,
          auth: c2Auth(dir),
        });
        return true;
      } catch {
        client?.close();
        return false;
      }
    },
    timeout,
    250,
  );
  assert(ok, 'the app server pipe never accepted a hello');
  return client;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });

async function visibleAndOnscreen(page, locator) {
  await locator.waitFor({ state: 'visible', timeout });
  const box = await locator.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert(
    box &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= viewport.width + 1 &&
      box.y + box.height <= viewport.height + 1,
    `surface is off-screen: ${JSON.stringify({ box, viewport })}`,
  );
  return box;
}

async function shot(page, locator, name) {
  await visibleAndOnscreen(page, locator);
  const dir = process.env.CONDUIT_E2E_SHOTS || attemptDir();
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await locator.screenshot({ path: join(dir, `${name}.png`), timeout });
}

async function type(page, field, text) {
  await field.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(text);
}

const annProfile = fakeAgentProfile('guest-links-ann');
const samProfile = profileDir('guest-links-sam');
settings(annProfile);
settings(samProfile);

await runScenario(
  scenario,
  async ({ page: ann, userDataDir, log }) => {
    const samApp = await launchApp({ userDataDir: samProfile, openFolder: false });
    const sam = samApp.page;
    let annServer;
    let samServer;
    try {
      annServer = await connect(userDataDir);
      samServer = await connect(samProfile);
      const port = await guestPort();
      const address = `127.0.0.1:${port}`;
      await annServer.call('serverSettings.patch', {
        patch: { networkBindHost: '127.0.0.1', networkPort: port, networkSelfName: 'Ann' },
      });
      await samServer.call('serverSettings.patch', { patch: { networkSelfName: 'Sam' } });
      const annId = (await annServer.call('link.list')).machineId;
      const samId = (await samServer.call('link.list')).machineId;

      phase('Invite and join with the address and three words');
      await button(ann, 'Invite someone').click();
      const invite = dialog(ann, 'Invite someone');
      const inviteAddress = invite
        .getByRole('list', { name: 'Invite addresses' })
        .getByText(address);
      await inviteAddress.waitFor({ timeout });
      await annServer.call('pairing.start', { trust: 'guest' });
      await invite.getByText('The invite was cancelled.').waitFor({ timeout });
      await button(invite, 'Close').click();
      await button(ann, 'Invite someone').click();
      await inviteAddress.waitFor({ timeout });
      await invite
        .getByText(`forward ports ${port} and ${port + 1}`, { exact: false })
        .waitFor({ timeout });
      await shot(ann, invite, '01-invite');
      const code = await invite.locator('.guest-dialog__code').innerText();

      await button(sam, 'Join an invite').click();
      const joinInvite = dialog(sam, 'Join an invite');
      await shot(sam, joinInvite, '02-join');
      await type(sam, joinInvite.getByLabel('Invite address'), '127.0.0.1:1');
      await type(sam, joinInvite.getByLabel('Three invite words'), code);
      await sam.keyboard.press('Enter');
      await joinInvite
        .getByText('Could not reach that address.', { exact: false })
        .waitFor({ timeout });
      assert(
        (await joinInvite.getByLabel('Three invite words').inputValue()) === code,
        'Retry lost the invite words',
      );
      await type(sam, joinInvite.getByLabel('Invite address'), address);
      await button(joinInvite, 'Retry').click();

      phase('Compare the fingerprint and confirm both names');
      await joinInvite.getByText('Ann invited you as a guest.').waitFor({ timeout });
      await invite.getByText('Inviting Sam as a guest.').waitFor({ timeout });
      assert(
        (await joinInvite.locator('.guest-dialog__code').innerText()) ===
          (await invite.locator('.guest-dialog__code').innerText()),
        'pairing dialogs show different fingerprints',
      );
      await shot(ann, invite, '03-inviter-fingerprint');
      await shot(sam, joinInvite, '04-joiner-fingerprint');
      assert(
        (await invite.getByLabel('Name for Sam').inputValue()) === 'Sam',
        'inviter name was not prefilled',
      );
      assert(
        (await joinInvite.getByLabel('Name for Ann').inputValue()) === 'Ann',
        'joiner name was not prefilled',
      );
      assert(
        await button(invite, 'Confirm').isEnabled(),
        'inviter must be able to confirm the announced name',
      );
      assert(
        await button(joinInvite, 'Confirm').isEnabled(),
        'joiner must be able to confirm the announced name',
      );
      await type(sam, joinInvite.getByLabel('Name for Ann'), 'lead');
      await joinInvite.getByText('Choose a name other than you or lead').waitFor({ timeout });
      assert(
        await button(joinInvite, 'Confirm').isDisabled(),
        'reserved guest names must be refused',
      );
      await type(sam, joinInvite.getByLabel('Name for Ann'), 'Ann');
      await button(ann, 'Confirm').click();
      await invite.getByText('Waiting for the other person to confirm…').waitFor({ timeout });
      await shot(ann, invite, '05-waiting');
      await joinInvite.getByLabel('Name for Ann').click();
      await sam.keyboard.press('Enter');
      await shot(sam, joinInvite.getByText('Guest link connected.'), '06-confirmed');
      await button(ann, 'Done').click();
      await button(sam, 'Done').click();
      const annGuest = ann.locator(`[data-guest-machine="${samId}"]`);
      const samGuest = sam.locator(`[data-guest-machine="${annId}"]`);
      await annGuest.getByText('Connected', { exact: true }).waitFor({ timeout });
      await samGuest.getByText('Connected', { exact: true }).waitFor({ timeout });
      await shot(ann, annGuest, '07-guest-row');

      phase('Share a session from the row menu');
      const work = join(userDataDir, 'work');
      mkdirSync(work, { recursive: true });
      writeFileSync(join(work, 'reply.png'), png);
      await tapMcp(ann);
      const agent = await openFake(ann, work);
      const card = ann.locator(`[data-agent-tree] .session[data-sessionid="${agent.sessionId}"]`);
      const cardBox = await visibleAndOnscreen(ann, card);
      await ann.mouse.click(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2, {
        button: 'right',
      });
      const shareMenu = ann.getByRole('menuitem', { name: 'Share with Sam…', exact: true });
      await shot(ann, shareMenu, '08-share-menu');
      await shareMenu.click();
      const share = dialog(ann, 'Share with Sam');
      assert(
        (await share.getByLabel('Session label').inputValue()).length > 0,
        'missing default label',
      );
      assert(
        await share.getByRole('checkbox', { name: 'Sam may give this session tasks' }).isChecked(),
        'tasks must default on',
      );
      await share
        .getByText('The agent can still paste text', { exact: false })
        .waitFor({ timeout });
      await type(ann, share.getByLabel('Session label'), 'Image maker');
      await shot(ann, share, '09-share-dialog');
      await button(ann, 'Share').click();
      await share.waitFor({ state: 'hidden', timeout });

      phase('Compose as Sam, pick a binary file, and save the reply');
      await showRightView(sam, 'messages');
      await button(sam, 'New message').click();
      const compose = sam.getByRole('form', { name: 'New message' });
      await compose
        .locator('.mcpmsg-compose__recipient', { hasText: `you@${annId}` })
        .getByText('Ann', { exact: true })
        .waitFor({ timeout });
      await compose.locator('.mcpmsg-compose__recipient', { hasText: 'Image maker' }).click();
      await type(sam, compose.getByLabel('Subject'), 'Guest attachment round trip');
      await type(sam, compose.getByLabel('Message', { exact: true }), 'Please send a PNG back');
      const binaryPath = join(samProfile, 'request.bin');
      writeFileSync(binaryPath, payload);
      await samApp.app.evaluate(({ dialog }, filename) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] });
      }, binaryPath);
      await button(compose, 'Attach files…').click();
      await shot(sam, compose.getByRole('list', { name: 'Attached files' }), '10-compose-files');
      await button(sam, 'Send').click();
      await compose.waitFor({ state: 'hidden', timeout });

      let message;
      const received = await until(async () => {
        const inbox = await callTool(ann, agent.sessionId, 'read_inbox', { unread_only: false });
        message = inbox.messages?.find((item) => item.body.includes('Please send a PNG back'));
        return Boolean(message);
      }, timeout);
      assert(received, 'Ann did not receive the composed guest message');
      const attachment = message.attachments.find((item) => item.name === 'request.bin');
      assert(attachment, 'Ann did not receive the binary attachment');
      const verified = await annServer.call('mcp.fromRenderer', {
        windowId: 0,
        message: {
          type: 'mcp:attachment:get',
          requestId: 1,
          messageId: message.message_id,
          attachmentId: attachment.attachment_id,
        },
      });
      assert(
        verified.reply?.result?.value?.base64 === payload.toString('base64'),
        'binary bytes changed',
      );

      const reply = await callTool(ann, agent.sessionId, 'send_message', {
        to: [`you@${samId}`],
        thread_id: message.thread_id,
        body: 'Here is the PNG',
        attachments: [{ path: 'reply.png' }],
      });
      assert(reply.recipients?.[0]?.status === 'queued', `reply: ${JSON.stringify(reply)}`);
      await sam.getByRole('option', { name: /Guest attachment round trip/ }).click({ timeout });
      await button(sam, 'Open attachment: reply.png').click({ timeout });
      const preview = dialog(sam, 'reply.png');
      await button(preview, 'Save as…').waitFor({ timeout });
      await shot(sam, preview, '11-attachment-preview');

      const saved = join(samProfile, 'saved.png');
      await samApp.app.evaluate(({ dialog }, destination) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
      }, saved);
      await button(sam, 'Save as…').click();
      assert(
        await until(() => {
          try {
            return readFileSync(saved).equals(png);
          } catch (error) {
            if (error.code === 'ENOENT') return false;
            throw error;
          }
        }, timeout),
        'Save as did not write an identical payload',
      );

      await button(preview, 'Close').click();

      if (process.platform === 'win32') {
        assert(
          readFileSync(`${saved}:Zone.Identifier`, 'utf8').includes('ZoneId=3'),
          'guest attachment is missing its Internet-zone marker',
        );
      }

      phase('Remove the share and guest link from Settings');
      await annGuest.locator('.machine-row__main').click();
      await ann.getByRole('heading', { name: 'Sam · guest' }).waitFor({ timeout });
      const shareEntry = ann
        .locator('.guest-settings__shares li')
        .filter({ hasText: 'Image maker' });
      await shot(ann, shareEntry, '12-share-list');
      await button(ann, 'Remove share Image maker').click();
      await ann.getByText('No sessions shared.', { exact: true }).waitFor({ timeout });
      await button(ann, 'Remove Sam').click();
      const confirmation = ann.getByRole('alertdialog', { name: 'Remove Sam?' });
      await shot(ann, confirmation, '13-remove-confirmation');
      await button(confirmation, 'Remove Sam').click();
      await ann.getByText('No linked machines yet.', { exact: true }).waitFor({ timeout });
      await samGuest.getByText('Revoked by peer', { exact: true }).waitFor({ timeout });
      await shot(sam, samGuest, '14-revoked-by-peer');
      log('Two profiles paired, transferred both payloads, and removed guest access');
    } finally {
      annServer?.close();
      samServer?.close();
      await samApp.cleanup();
    }
  },
  { userDataDir: annProfile, openFolder: false },
);
