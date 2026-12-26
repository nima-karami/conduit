import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isCloudOrigin } from '@conduit/protocol/network/cloud-caller';
import { parseStrictJson } from '@conduit/protocol/strict-json';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const release = z.strictObject({
  version: z
    .string()
    .max(64)
    .regex(/^(?:0|[1-9]\d{0,14})(?:\.(?:0|[1-9]\d{0,14})){2}$/),
  files: z.record(
    z.enum(['linux-x64', 'darwin-arm64', 'win32-x64']),
    z.strictObject({ name: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }),
  ),
});
async function scripts(origin: string, dir?: string) {
  const unavailable = {
    sh: "echo 'No Conduit Lite release is available.' >&2\nexit 1",
    ps: "throw 'No Conduit Lite release is available.'",
  };
  if (!dir) return unavailable;
  const manifest = await readFile(join(dir, 'conduit-lite.json'), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    },
  );
  if (manifest === null) return unavailable;
  if (!isCloudOrigin(origin) || !/^[a-z0-9.:/[\]-]+$/i.test(origin))
    throw Error('Invalid installer origin');
  const { version, files } = release.parse(parseStrictJson(manifest, 65536));
  for (const [platform, file] of Object.entries(files))
    if (file.name !== `conduit-lite-${version}-${platform}.tar.gz`)
      throw Error('Unexpected release archive');
  const sh = await readFile(join(dir, 'install.sh'), 'utf8');
  const ps = await readFile(join(dir, 'install.ps1'), 'utf8');
  return {
    sh: `case "$(uname -s)-$(uname -m)" in
Linux-x86_64) digest='${files['linux-x64'].sha256}' ;;
Darwin-arm64) digest='${files['darwin-arm64'].sha256}' ;;
*) echo 'Conduit Lite is not available for this computer.' >&2; exit 1 ;;
esac
set -- '${version}' "$digest" '${origin}'
${sh}`,
    ps: `function Invoke-Installer {
${ps}
}
Invoke-Installer '${version}' '${files['win32-x64'].sha256}' '${origin}'`,
  };
}
export async function registerInstallers(app: FastifyInstance, origin: string, dir?: string) {
  const { sh, ps } = await scripts(origin, dir);
  // A truncated download must not start the installer.
  for (const [path, body] of [
    ['/install', `conduit_install() {\n${sh}\n}\nconduit_install\n`],
    ['/install.ps1', `function Install-Conduit {\n${ps}\n}\nInstall-Conduit\n`],
  ]) {
    app.get(path, async (_req, reply) => reply.type('text/plain; charset=utf-8').send(body));
  }
}
