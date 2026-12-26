import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { httpDownload } from './fetch-runtime.mjs';

let close = () => {};
afterEach(() => close());

async function serving(statuses: number[]) {
  const asked: number[] = [];
  const server = createServer((_request, response) => {
    const status = statuses[Math.min(asked.length, statuses.length - 1)];
    asked.push(status);
    response.writeHead(status).end('the file');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  close = () => void server.close();
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return { url, asked, file: join(mkdtempSync(join(tmpdir(), 'fetch-runtime-')), 'file') };
}

it('waits out an outage', async () => {
  const { url, asked, file } = await serving([503, 429, 200]);
  await httpDownload(url, file, [1, 1, 1]);
  expect(readFileSync(file, 'utf8')).toBe('the file');
  expect(asked).toEqual([503, 429, 200]);
});

it('gives up when the outage lasts, and names it', async () => {
  const { url, asked, file } = await serving([503]);
  await expect(httpDownload(url, file, [1, 1])).rejects.toThrow('HTTP 503');
  expect(asked).toHaveLength(3);
});

it('never asks again for a file that is not there', async () => {
  const { url, asked, file } = await serving([404]);
  await expect(httpDownload(url, file, [1, 1])).rejects.toThrow('HTTP 404');
  expect(asked).toHaveLength(1);
});
