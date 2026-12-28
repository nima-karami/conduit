import { homedir } from 'node:os';
import { formatRecord } from '@conduit/protocol/log-record';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: true } }));
vi.mock('electron-updater', () => ({ autoUpdater: { on: vi.fn(), checkForUpdates: vi.fn() } }));

import { handleUpdaterError } from './updater';

async function report(err: unknown, installing = false) {
  const send = vi.fn();
  const onEvent = vi.fn();
  await handleUpdaterError(err, {
    platform: 'win32',
    downloadedFile: null,
    installing,
    send,
    onEvent,
  });
  return {
    shown: send.mock.calls[0][0].message as string,
    logged: onEvent.mock.calls[0][1] as { error: unknown; status?: number },
  };
}

/** The shape of GitHubProvider's error: its text, then the HttpError's stack with the headers. */
const feedError = (status: number, text: string) =>
  Object.assign(
    new Error(
      [
        `Cannot find latest.yml in the latest release artifacts (https://github.com/o/r/releases/download/v1/latest.yml): HttpError: ${status} ${text}`,
        `"method: GET url: https://release-assets.example.com/latest.yml?sp=r&sig=SECRETSIG&jwt=SECRETJWT"`,
        'Headers: {',
        '  "server": "github.com",',
        '  "set-cookie": [',
        '    "_gh_sess=SECRETCOOKIE; path=/; HttpOnly"',
        '  ],',
        '  "authorization": "Bearer SECRETTOKEN"',
        '}',
        `    at createHttpError (${homedir()}/app.asar/node_modules/builder-util-runtime/out/httpExecutor.js:31:12)`,
        '    at ClientRequest.<anonymous> (node:events:519:28)',
      ].join('\n'),
    ),
    { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' },
  );

describe('what the user reads when an update fails', () => {
  it('is one plain sentence for a 404, and logs the status and none of the text', async () => {
    const { shown, logged } = await report(feedError(404, 'Not Found'));
    expect(shown).toBe("The update files aren't available yet. Try again later.");
    expect(logged.status).toBe(404);
    const line = formatRecord(
      { ts: 0, level: 'info', scope: 'updater', msg: 'error', data: logged },
      { service: 'conduit-app', version: '0', instance: 'i' },
    );
    expect(JSON.parse(line).error).toMatchObject({ code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' });
    expect(line).not.toMatch(/SECRET|latest\.yml|github\.com/);
    expect(line).not.toContain(homedir());
  });

  it.each([
    ['net::ERR_INTERNET_DISCONNECTED', {}, /couldn't reach the update server/],
    ['getaddrinfo ENOTFOUND github.com', { code: 'ENOTFOUND' }, /couldn't reach the update server/],
    [
      'Unable to find latest version on GitHub (https://x): HttpError: 503 Service Unavailable\n  at x',
      { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' },
      /server returned an error/,
    ],
    ['500 Internal\nHeaders: {}', { statusCode: 500 }, /server returned an error/],
    [
      'ZIP file not provided: [{"url":"https://x"}]',
      { code: 'ERR_UPDATER_ZIP_FILE_NOT_FOUND' },
      /files aren't available/,
    ],
    ['sha512 checksum mismatch, expected abc, got def\n    at x', {}, /couldn't update.*log/],
  ])('covers %s', async (message, extra, text) => {
    const { shown } = await report(Object.assign(new Error(message), extra));
    expect(shown).toMatch(text);
    expect(shown).not.toMatch(/https?:|\n|Headers/);
  });

  it('says install when the user had asked to install', async () => {
    expect((await report(new Error('spawn EACCES'), true)).shown).toMatch(/couldn't install/);
    expect((await report('not an Error object')).shown).toMatch(/couldn't update/);
  });
});
