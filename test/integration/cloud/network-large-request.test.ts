import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { expect, it } from 'vitest';
import { startCloud } from '../../../apps/cloud/main';

it('answers a body over the limit that keeps arriving, and goes on serving', async () => {
  const data = await mkdtemp(join(tmpdir(), 'cloud-large-'));
  const cloud = await startCloud({
    data: join(data, 'state'),
    origin: 'https://cloud.test',
    port: 0,
    providers: {},
  });
  try {
    const body = Buffer.alloc(3_000_000, 97);
    for (let round = 0; round < 3; round++) {
      const socket = connect(Number(new URL(cloud.url).port), '127.0.0.1');
      await once(socket, 'connect');
      // The server may hang up once it has answered, while this side is still writing.
      socket.on('error', () => {});
      const answer = text(socket).catch(() => '');
      socket.write(
        'POST /v2/devices HTTP/1.1\r\nHost: cloud.test\r\nX-Forwarded-For: 127.0.0.1\r\n' +
          'Content-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n',
      );
      socket.write(`${body.length.toString(16)}\r\n`);
      socket.write(body);
      socket.end('\r\n0\r\n\r\n');
      await answer;
    }
    const health = await fetch(new URL('/v2/health', cloud.url), {
      headers: { 'x-forwarded-for': '127.0.0.1' },
    });
    expect(health.status).toBeLessThan(500);
  } finally {
    await cloud.close();
    await rm(data, { recursive: true, force: true });
  }
});
