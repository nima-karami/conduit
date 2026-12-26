import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it.runIf(process.platform !== 'win32')(
  'an unsupported system stops before writing anything and a wrong hash installs nothing',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'lite-'));
    try {
      const bin = join(home, 'bin');
      mkdirSync(bin);
      const fake = (file: string, script: string) =>
        writeFileSync(join(bin, file), `#!/bin/sh\n${script}`, { mode: 0o700 });
      const run = () =>
        spawnSync(
          'sh',
          ['tools/installer/install.sh', '1.2.3', '0'.repeat(64), 'https://cloud.test'],
          { encoding: 'utf8', env: { HOME: home, TMPDIR: home, PATH: `${bin}:/usr/bin:/bin` } },
        );
      fake('uname', 'echo unsupported');
      expect(run().stderr).toContain("Conduit doesn't run on unsupported");
      expect(existsSync(join(home, '.local'))).toBe(false);
      fake('uname', 'if [ "$1" = -s ]; then echo Linux; else echo x86_64; fi');
      fake('curl', 'printf bad');
      expect(run().stderr).toContain('SHA-256');
      expect(existsSync(join(home, '.local'))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
it('sets a private umask before creating the temporary installer directory', () => {
  const sh = readFileSync('tools/installer/install.sh', 'utf8');
  expect(sh.indexOf('umask 077')).toBeGreaterThan(0);
  expect(sh.indexOf('umask 077')).toBeLessThan(sh.indexOf('mktemp'));
});

it.runIf(process.platform !== 'win32')('forwards only the explicit Lite takeover option', () => {
  const home = mkdtempSync(join(tmpdir(), 'use-lite-'));
  try {
    const fake = (name: string, body: string) =>
      writeFileSync(join(home, name), `#!/bin/sh\n${body}`, { mode: 0o700 });
    fake('uname', 'if [ "$1" = -s ]; then echo Linux; else echo x86_64; fi');
    fake('curl', 'printf bundle');
    fake('sha256sum', `echo ${'a'.repeat(64)}`);
    fake(
      'tar',
      `mkdir -p "$4/runtime"
printf '%s\\n' '#!/bin/sh' 'printf "%s" "$6" > "$HOME/option"' > "$4/runtime/node"
chmod +x "$4/runtime/node"`,
    );
    const run = (...options: string[]) =>
      spawnSync(
        'sh',
        ['tools/installer/install.sh', '1.2.3', 'a'.repeat(64), 'https://cloud.test', ...options],
        { env: { PATH: `${home}:/usr/bin:/bin`, HOME: home, TMPDIR: home } },
      );
    expect(run('--unknown').status).toBe(1);
    expect(run('--use-lite', 'extra').status).toBe(1);
    expect(existsSync(join(home, 'option'))).toBe(false);
    expect(run().status).toBe(0);
    expect(readFileSync(join(home, 'option'), 'utf8')).toBe('');
    expect(run('--use-lite').status).toBe(0);
    expect(readFileSync(join(home, 'option'), 'utf8')).toBe('--use-lite');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
