import {
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { Principal } from '@conduit/protocol/network/access';
import { ChannelClosed } from '@conduit/protocol/network/channel';
import { httpDown } from '@conduit/protocol/network/channel-messages';
import { beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import type { Hold } from '../../network/session/accept';
import { type Reach, remoteReach, secretsOf } from '../reach';
import { openPreviewChannel } from './channel';
import { createPreviewTokens, MAX_PREVIEW_BYTES } from './confine';

const ben: Principal = { person: 'ben', device: 'phone', via: 'client' };
const tokens = createPreviewTokens(Buffer.alloc(32, 1));
let base: string;
let site: string;
let other: string;
beforeEach(() => {
  base = realpathSync.native(testTempDir('conduit-preview-channel-'));
  [site, other] = [path.join(base, 'site'), path.join(base, 'other')];
  for (const dir of [site, other, path.join(site, 'a b')]) mkdirSync(dir);
  writeFileSync(path.join(site, 'index.html'), '<p>hello</p>');
  writeFileSync(path.join(site, 'a b', 'ü.css'), 'p{}');
  writeFileSync(path.join(site, '.env'), 'KEY=1');
  writeFileSync(path.join(site, 'empty.js'), '');
  writeFileSync(path.join(other, 'secret.txt'), 'other text');
  symlinkSync(other, path.join(site, 'link'), 'junction');
});

/** What happens in the moment between the check of a file and its opening. */
let meanwhile = () => {};
vi.mock('@conduit/workspace/open-regular', async (original) => {
  const real = await original<typeof import('@conduit/workspace/open-regular')>();
  const openResolved: typeof real.openResolved = (file) => {
    meanwhile();
    return real.openResolved(file);
  };
  return { ...real, openResolved };
});
beforeEach(() => {
  meanwhile = () => {};
});

type Down = ReturnType<typeof httpDown.parse>;
async function setup({
  root = site,
  roots = () => [site, other],
  files = 'filtered' as const,
} = {}) {
  const sent: Down[] = [];
  const send = vi.fn(async (text: string) => {
    sent.push(httpDown.parse(JSON.parse(text)));
  });
  const reach = (scope: 'owner' | 'filtered'): Reach =>
    remoteReach({ roots, files: scope, isSecret: secretsOf(path.join(base, 'profile')) });
  const channel = openPreviewChannel(
    { tokens, roots, reach },
    { name: (await tokens.grant(root))?.token ?? '', send },
  );
  const hold = vi.fn((_work: Promise<unknown>) => {});
  let n = 0;
  async function get(url: string, range?: string, scope: 'owner' | 'filtered' = files) {
    const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    await channel.handle({ kind: 'preview', body: { id, path: url, range } }, ben, scope, hold);
    const mine = sent.filter((m) => m.id === id);
    const [head] = mine;
    const parts = mine.flatMap((m) => ('body' in m ? [m] : []));
    return {
      error: 'error' in head ? head.error : undefined,
      status: 'status' in head ? head.status : undefined,
      headers: 'headers' in head ? head.headers : {},
      text: Buffer.concat(parts.map((m) => Buffer.from(m.body, 'base64'))).toString(),
      more: parts.map((m) => m.more),
    };
  }
  return { channel, get, sent, send, hold };
}

it('serves a file with its type, whatever its name and query are', async () => {
  const { get } = await setup();
  expect(await get('/index.html?v=1')).toMatchObject({
    status: 200,
    headers: { 'content-type': 'text/html', 'accept-ranges': 'bytes' },
    text: '<p>hello</p>',
    more: [false],
  });
  expect(await get(`/a%20b/${encodeURIComponent('ü.css')}`)).toMatchObject({
    status: 200,
    headers: { 'content-type': 'text/css' },
    text: 'p{}',
  });
  expect(await get('/empty.js')).toMatchObject({ status: 200, text: '', more: [false] });
});

it("a token for one root can't read another", async () => {
  const mine = await setup();
  expect(await mine.get('/link/secret.txt')).toMatchObject({ error: 'not_found' });
  expect(await mine.get('/secret.txt')).toMatchObject({ error: 'not_found' });
  // The root itself is open to this person, only not under this token.
  expect(await (await setup({ root: other })).get('/secret.txt')).toMatchObject({
    text: 'other text',
  });
  expect(JSON.stringify(mine.sent)).not.toContain(Buffer.from('other text').toString('base64'));
});

it('`..` and symlinks out are refused, however they are written', async () => {
  const { get } = await setup();
  const ways = ['/../other/secret.txt', '/%2e%2e/other/secret.txt', '/..%2Fother%2Fsecret.txt'];
  for (const url of [...ways, '/link/secret.txt', '/a//b', 'index.html', '/%zz', '/a%5cb', '/'])
    expect(await get(url), url).toMatchObject({ error: 'not_found', status: undefined });
});

it("keeps a project's secrets from another person, and not from its owner", async () => {
  const { get } = await setup();
  expect(await get('/.env')).toMatchObject({ error: 'not_found' });
  expect(await get('/.env', undefined, 'owner')).toMatchObject({ status: 200, text: 'KEY=1' });
});

it('serves nothing once the project is no longer open to this person', async () => {
  let roots = [site];
  const { get } = await setup({ roots: () => roots });
  expect(await get('/index.html')).toMatchObject({ status: 200 });
  roots = [];
  expect(await get('/index.html')).toMatchObject({ error: 'not_found' });
});

it('serves the part of a file a player asks for', async () => {
  const { get } = await setup();
  const size = '<p>hello</p>'.length;
  const cases: [string, number, string, string | undefined][] = [
    ['bytes=3-7', 206, 'hello', `bytes 3-7/${size}`],
    ['bytes=8-', 206, '</p>', `bytes 8-11/${size}`],
    ['bytes=-4', 206, '</p>', `bytes 8-11/${size}`],
    ['bytes=8-999', 206, '</p>', `bytes 8-11/${size}`],
    ['bytes=12-', 416, '', `bytes */${size}`],
    // Several ranges and other units may be ignored: the whole file is a right answer.
    ['bytes=0-1,3-4', 200, '<p>hello</p>', undefined],
    ['lines=1-2', 200, '<p>hello</p>', undefined],
  ];
  for (const [range, status, text, part] of cases) {
    const reply = await get('/index.html', range);
    expect(reply, range).toMatchObject({ status, text });
    expect(reply.headers['content-range'], range).toBe(part);
  }
});

it('sends a large file in parts that each fit the channel, in order', async () => {
  const { get, sent } = await setup();
  const text = Array.from({ length: 90_000 }, (_, i) => String(i).padStart(9, '0')).join('');
  writeFileSync(path.join(site, 'big.txt'), text);
  const reply = await get('/big.txt');
  expect(reply.text === text).toBe(true);
  expect(reply.more.length).toBeGreaterThan(2);
  expect(reply.more.slice(0, -1).every(Boolean) && !reply.more.at(-1)).toBe(true);
  expect(Math.max(...sent.map((m) => JSON.stringify(m).length))).toBeLessThan(256 * 1024);
});

it('says why a file over the limit is not shown, unless it is a secret', async () => {
  const { get } = await setup();
  writeFileSync(path.join(site, '.env.big'), Buffer.alloc(8 * 1024 * 1024 + 1));
  expect(await get('/.env.big')).toMatchObject({ error: 'not_found' });
  writeFileSync(path.join(site, 'huge.mp4'), Buffer.alloc(8 * 1024 * 1024 + 1));
  expect(await get('/huge.mp4')).toMatchObject({ status: 413, text: '', more: [false] });
});

it('refuses a ranged preview if the opened document has grown past the file limit', async () => {
  const { get } = await setup();
  const file = path.join(site, 'index.html');
  meanwhile = () => truncateSync(file, MAX_PREVIEW_BYTES + 1);
  expect(await get('/index.html', 'bytes=0-0')).toMatchObject({ status: 413, text: '' });
});

it('ends a file that is cut short while it is sent', async () => {
  const { get, send, sent } = await setup();
  const file = path.join(site, 'big.txt');
  writeFileSync(file, Buffer.alloc(1024 * 1024));
  send.mockImplementation(async (text) => {
    sent.push(httpDown.parse(JSON.parse(text)));
    if (sent.length === 2) writeFileSync(file, '');
    if (sent.length > 20) throw new Error('never ends');
  });
  expect((await get('/big.txt')).more.at(-1)).toBe(false);
});

it('stops reading when the page has gone', async () => {
  const { channel, get, send, sent } = await setup();
  writeFileSync(path.join(site, 'big.txt'), Buffer.alloc(4 * 1024 * 1024));
  send.mockImplementation(async (text) => {
    sent.push(httpDown.parse(JSON.parse(text)));
    if (sent.length === 2) channel.dispose(null);
  });
  await get('/big.txt');
  expect(sent).toHaveLength(2);
  const closed = await setup();
  closed.send.mockRejectedValue(new ChannelClosed(null));
  await closed.channel.handle(
    { kind: 'preview', body: { id: '00000000-0000-4000-8000-000000000001', path: '/big.txt' } },
    ben,
    'filtered',
    vi.fn<Hold>(),
  );
  expect(closed.send).toHaveBeenCalledOnce();
});

it('serves nothing that took the place of a file after it was checked', async () => {
  const { get, sent } = await setup();
  meanwhile = () => {
    renameSync(path.join(site, 'index.html'), path.join(site, 'old.html'));
    symlinkSync(path.join(other, 'secret.txt'), path.join(site, 'index.html'));
  };
  expect(await get('/index.html')).toMatchObject({ error: 'not_found', status: undefined });
  meanwhile = () => {
    renameSync(path.join(site, 'a b'), path.join(site, 'moved'));
    writeFileSync(path.join(other, 'ü.css'), 'other text');
    symlinkSync(other, path.join(site, 'a b'), 'junction');
  };
  expect(await get(`/a%20b/${encodeURIComponent('ü.css')}`)).toMatchObject({ error: 'not_found' });
  expect(JSON.stringify(sent)).not.toContain(Buffer.from('other text').toString('base64'));
});

it('holds the file it sends, so that access is watched meanwhile', async () => {
  const { get, hold } = await setup();
  await get('/index.html');
  expect(hold).toHaveBeenCalledOnce();
});

it('checks and opens again when a file was replaced in between, as saving does', async () => {
  const { get } = await setup();
  writeFileSync(path.join(site, 'saved.html'), '<p>saved</p>');
  let times = 0;
  meanwhile = () => {
    if (++times > 1) return;
    rmSync(path.join(site, 'index.html'));
    symlinkSync(path.join(site, 'saved.html'), path.join(site, 'index.html'));
  };
  const url = '/index.html';
  expect(await get(url)).toMatchObject({ status: 200, text: '<p>saved</p>' });
  expect(times).toBe(2);
});
