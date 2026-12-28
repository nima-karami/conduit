import { once } from 'node:events';
import { unlink } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { reportFault } from '../fault';

const socketPath = (data: string) => join(data, 'backup.sock');
// Only the service account can traverse the private state directory.
export async function listenForBackup(
  data: string,
  backup: (target: string) => Promise<void>,
  forget: (source: string) => void,
) {
  const control = createServer(async (req, res) => {
    try {
      const path = req.headers.destination;
      if (
        req.method !== 'POST' ||
        !['/backup', '/forget'].includes(req.url ?? '') ||
        typeof path !== 'string' ||
        !isAbsolute(decodeURIComponent(path))
      ) {
        res.writeHead(400).end();
        return;
      }
      if (req.url === '/forget') forget(decodeURIComponent(path));
      else await backup(decodeURIComponent(path));
      res.writeHead(204).end();
    } catch (error) {
      reportFault('control', error);
      res.writeHead(500).end();
    }
  });
  // A crash can leave a socket inode. Never unlink another live listener.
  const probe = connect(socketPath(data));
  try {
    await once(probe, 'connect');
    throw Error('Backup service already running');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ECONNREFUSED') await unlink(socketPath(data));
    else if (code !== 'ENOENT') throw error;
  } finally {
    probe.destroy();
  }
  control.listen(socketPath(data));
  await once(control, 'listening');
  return () => control.close();
}
export async function requestBackup(
  data: string,
  destination: string,
  operation: 'backup' | 'forget' = 'backup',
) {
  const req = request({
    socketPath: socketPath(data),
    path: `/${operation}`,
    method: 'POST',
    headers: { destination: encodeURIComponent(destination) },
    agent: false,
  });
  const response = once(req, 'response');
  req.end();
  const [res] = await response;
  res.resume();
  if (res.statusCode !== 204) throw Error('Backup failed');
}
