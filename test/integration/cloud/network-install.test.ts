import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { expect, it } from 'vitest';
import { startCloud } from '../../../apps/cloud/main';

const origin = 'https://cloud.test';
async function withCloud(
  installerDir: string,
  check: (get: (path: string) => Promise<string>) => Promise<void>,
) {
  const cloud = await startCloud({
    data: join(installerDir, 'data'),
    installerDir,
    origin,
    port: 0,
    providers: {},
  });
  try {
    await check(async (path) => {
      const req = request(new URL(path, cloud.url), {
        headers: { host: 'cloud.test', 'x-forwarded-for': '127.0.0.1' },
      });
      const pending = once(req, 'response');
      req.end();
      const [res] = await pending;
      let text = '';
      for await (const bytes of res) text += bytes;
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/plain/);
      expect(res.headers['cache-control']).toBe('no-store');
      return text;
    });
  } finally {
    await cloud.close();
  }
}
async function shell(script: string, dir: string, base: string) {
  const child = spawn('/bin/sh', [], {
    env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir, CONDUIT_LITE_DOWNLOAD: base },
  });
  const ended = once(child, 'close');
  const stderr = text(child.stderr);
  child.stdin.end(script);
  return { status: (await ended)[0], stderr: await stderr };
}
it.skipIf(process.platform === 'win32')(
  'serves complete, pinned, cache-free installers over loopback and does nothing when cut short',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cloud-install-'));
    const version = '1.2.3';
    const hits: string[] = [];
    const server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.end(bundle);
    });
    let bundle: Buffer;
    try {
      await mkdir(join(dir, 'runtime'));
      await writeFile(
        join(dir, 'runtime/node'),
        '#!/bin/sh\nprintf "%s\\n" "$2" "$3" "$4" "$5" > "$HOME/result"\n',
        { mode: 0o700 },
      );
      bundle = execFileSync('tar', ['-czf', '-', '-C', dir, 'runtime']);
      const digest = createHash('sha256').update(bundle).digest('hex');
      const files = Object.fromEntries(
        ['linux-x64', 'darwin-arm64', 'win32-x64'].map((platform, i) => [
          platform,
          {
            name: `conduit-lite-${version}-${platform}.tar.gz`,
            sha256: i ? String(i).repeat(64) : digest,
          },
        ]),
      );
      for (const name of ['install.sh', 'install.ps1'])
        await copyFile(join('tools/installer', name), join(dir, name));
      const manifest = join(dir, 'conduit-lite.json');
      await writeFile(manifest, JSON.stringify({ version, files }));
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      await withCloud(dir, async (get) => {
        await rm(manifest);
        const sh = await get('/install');
        const ps = await get('/install.ps1');
        for (const script of [sh, ps]) {
          expect(script).toContain(origin);
          expect(script).toContain(version);
          expect(script.trimEnd().split('\n').at(-1)).toMatch(
            /^Install-Conduit$|^conduit_install$/,
          );
        }
        expect(sh).toContain('1'.repeat(64));
        expect(ps).toContain('2'.repeat(64));
        for (const cut of [
          sh.indexOf('curl -fsSL'),
          sh.indexOf('tar -xzf'),
          sh.lastIndexOf('conduit_install'),
        ]) {
          expect(cut).toBeGreaterThan(0);
          await shell(sh.slice(0, cut), dir, base);
        }
        for (const [system, arch] of [
          ['Linux', 'aarch64'],
          ['Darwin', 'x86_64'],
        ]) {
          await writeFile(
            join(dir, 'uname'),
            `#!/bin/sh
if [ "$1" = -s ]; then echo ${system}; else echo ${arch}; fi
`,
            { mode: 0o700 },
          );
          const result = await shell(sh, dir, base);
          expect(result.status).toBe(1);
          expect(result.stderr).toContain('not available for this computer');
          await rm(join(dir, 'uname'));
        }
        expect(hits).toEqual([]);
        if (process.platform === 'linux' && process.arch === 'x64') {
          const good = bundle;
          bundle = Buffer.from('wrong archive');
          expect((await shell(sh, dir, base)).status).toBe(1);
          await expect(readFile(join(dir, 'result'))).rejects.toMatchObject({ code: 'ENOENT' });
          expect(hits.splice(0)).toEqual(['/conduit-lite-1.2.3-linux-x64.tar.gz']);
          bundle = good;
          expect((await shell(sh, dir, base)).status).toBe(0);
          expect(hits).toEqual(['/conduit-lite-1.2.3-linux-x64.tar.gz']);
          expect(await readFile(join(dir, 'result'), 'utf8')).toBe(
            [join(dir, '.local'), origin, version, digest, ''].join('\n'),
          );
        }
      });
      await withCloud(dir, async (get) => {
        expect((await shell(await get('/install'), dir, base)).status).toBe(1);
        const ps = await get('/install.ps1');
        expect(ps).toContain("throw 'No Conduit Lite release");
        expect(ps).not.toMatch(/\bexit\b/i);
      });
      for (const name of [
        'conduit-lite-1.2.4-linux-x64.tar.gz',
        'conduit-lite-1.2.3-darwin-arm64.tar.gz',
      ]) {
        await writeFile(
          manifest,
          JSON.stringify({ version, files: { ...files, 'linux-x64': { name, sha256: digest } } }),
        );
        await expect(withCloud(dir, async () => {})).rejects.toThrow();
      }
      await writeFile(manifest, JSON.stringify({ version: "1.2.3';exit", files }));
      await expect(withCloud(dir, async () => {})).rejects.toThrow();
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
  30000,
);
