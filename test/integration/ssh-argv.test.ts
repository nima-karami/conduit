import { spawnSync } from 'node:child_process';
import { devNull } from 'node:os';
import { win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { remoteForTest } from '../../src/network/remote-scripts';
import {
  classifySshFailure,
  controlDir,
  controlDirMaxBytes,
  controlPathIn,
  personSshArgv,
  posixQuote,
  readE2eSshArgsPrefix,
  setupSshArgv,
  sshArgv,
} from '../../src/network/ssh-argv';

const join = (...p: string[]) => p.join('/');

describe('control paths that ssh must read whole', () => {
  // ssh -G resolves its config without connecting, so these run the real ssh on our argv; -F
  // devNull keeps the machine's own ssh config out of it. A
  // Windows profile or "Application Support" puts a space in the dir; ssh splits an -o value on
  // whitespace, and it expands %-tokens in a ControlPath.
  const resolved = (argv: string[]) => {
    const options = argv.slice(0, argv.indexOf('--'));
    const r = spawnSync('ssh', ['-F', devNull, '-G', ...options, 'example.invalid'], {
      encoding: 'utf8',
    });
    return {
      status: r.status,
      controlPath: /^controlpath (.*)$/m.exec(r.stdout)?.[1],
      stderr: r.stderr,
    };
  };
  const dirs = [
    '/Users/First Last/Library/Application Support/Conduit/ssh',
    '/tmp/a  two spaces/ssh',
    '/tmp/100%/ssh',
    '/tmp/%C %d %%/ssh',
    '/tmp/quote\'and"tab\tdir',
  ];

  for (const dir of dirs) {
    const controlPath = controlPathIn(dir, join);
    const whole = new RegExp(`^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[0-9a-f]{40}$`);

    it(`batch argv keeps ${JSON.stringify(dir)}`, () => {
      const r = resolved(sshArgv({ target: 'vm', controlPath, remote: ['true'] }) as string[]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.controlPath).toMatch(whole);
    });

    it(`needs-person argv keeps ${JSON.stringify(dir)}`, () => {
      const r = resolved(personSshArgv({ target: 'vm', controlPath }) as string[]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.controlPath).toMatch(whole);
    });
  }

  it('doubles % so ssh expands only the hash token', () => {
    expect(controlPathIn('/tmp/100%', join)).toBe('/tmp/100%%/%C');
  });

  it('cannot keep an env reference literal, which is why controlDir skips such a dir', () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal ${ in a path is the input under test
    const controlPath = controlPathIn('/tmp/x${HOME}', join);
    const r = resolved(sshArgv({ target: 'vm', controlPath, remote: ['true'] }) as string[]);
    expect(r.controlPath ?? r.stderr).not.toMatch(/^\/tmp\/x\$\{HOME\}\//);
  });
});

describe('posixQuote', () => {
  it('wraps each argument in single quotes and joins them with spaces', () => {
    expect(posixQuote(['node', 'main.js', '--user-data', '/home/u/x y'])).toBe(
      "'node' 'main.js' '--user-data' '/home/u/x y'",
    );
  });

  it("escapes a single quote as '\\''", () => {
    expect(posixQuote(["it's"])).toBe(`'it'\\''s'`);
  });

  it('refuses an argument containing NUL, LF or CR', () => {
    expect(posixQuote(['a\0b'])).toBeNull();
    expect(posixQuote(['a\nb'])).toBeNull();
    expect(posixQuote(['a\rb'])).toBeNull();
  });
});

describe('sshArgv with a raw remote command', () => {
  const script = "sh -c 'a\nb' conduit 'eA=='";

  it('passes the raw string verbatim as the last argv element', () => {
    const argv = sshArgv({
      target: 'vm',
      controlPath: '/d/%C',
      rawRemote: remoteForTest(script),
    });
    expect(argv).toBeInstanceOf(Array);
    expect((argv as string[]).at(-1)).toBe(script);
    expect((argv as string[]).at(-2)).toBe('vm');
  });

  it('keeps the same fixed options as the quoted form', () => {
    const quoted = sshArgv({
      target: 'vm',
      controlPath: '/d/%C',
      remote: ['node'],
    }) as string[];
    const raw = sshArgv({
      target: 'vm',
      controlPath: '/d/%C',
      rawRemote: remoteForTest('node'),
    }) as string[];
    expect(raw.slice(0, -1)).toEqual(quoted.slice(0, -1));
  });

  it('still checks the target allowlist', () => {
    expect(
      sshArgv({
        target: '-oProxyCommand=x',
        controlPath: '/d/%C',
        rawRemote: remoteForTest('x'),
      }),
    ).toEqual({
      error: 'bad_target',
    });
    expect(
      sshArgv({ target: 'a;rm', controlPath: '/d/%C', rawRemote: remoteForTest('x') }),
    ).toEqual({
      error: 'bad_target',
    });
  });

  it('refuses a NUL, which cannot cross the exec boundary', () => {
    expect(
      sshArgv({ target: 'vm', controlPath: '/d/%C', rawRemote: remoteForTest('a\0b') }),
    ).toEqual({
      error: 'bad_arg',
    });
  });
});

describe('sshArgv', () => {
  it('returns the fixed argv with the target after --', () => {
    expect(
      sshArgv({
        target: 'vm',
        controlPath: '/d/%C',
        remote: ['node', 'main.js'],
      }),
    ).toEqual([
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'ClearAllForwardings=yes',
      '-o',
      'ForwardAgent=no',
      '-o',
      'ForwardX11=no',
      '-o',
      'ServerAliveInterval=5',
      '-o',
      'ServerAliveCountMax=3',
      '-o',
      'ControlMaster=auto',
      '-S',
      '/d/%C',
      '-o',
      'ControlPersist=60',
      '--',
      'vm',
      "'node' 'main.js'",
    ]);
  });

  it('never carries StrictHostKeyChecking', () => {
    const argv = sshArgv({
      target: 'vm',
      controlPath: '/d/%C',
      remote: ['node'],
    });
    expect(argv).toBeInstanceOf(Array);
    expect((argv as string[]).join(' ')).not.toMatch(/StrictHostKeyChecking|accept-new/);
  });

  it('refuses a target that starts with -', () => {
    expect(
      sshArgv({
        target: '-oProxyCommand=x',
        controlPath: '/d/%C',
        remote: ['node'],
      }),
    ).toEqual({
      error: 'bad_target',
    });
  });

  it('refuses an empty target, or one with whitespace or NUL', () => {
    for (const target of ['', 'a b', 'a\tb', 'a\nb', 'a\0b']) {
      expect(sshArgv({ target, controlPath: '/d/%C', remote: ['node'] })).toEqual({
        error: 'bad_target',
      });
    }
  });

  it('refuses shell metacharacters and option-like text in a target', () => {
    for (const target of [';id', 'a`id`', '$(x)', 'host=x', 'h|x', "it's"]) {
      expect(sshArgv({ target, controlPath: '/d/%C', remote: ['node'] })).toEqual({
        error: 'bad_target',
      });
    }
  });

  it('accepts user@host, IPv6 literals, dotted names and zone ids', () => {
    for (const target of ['user@host', '[::1]', 'host.local', 'fe80::1%eth0']) {
      expect(sshArgv({ target, controlPath: '/d/%C', remote: ['node'] })).toBeInstanceOf(Array);
    }
  });

  it('refuses a remote argument that cannot be quoted', () => {
    expect(sshArgv({ target: 'vm', controlPath: '/d/%C', remote: ['node', 'a\nb'] })).toEqual({
      error: 'bad_arg',
    });
  });
});

describe('controlDir', () => {
  // The bound socket is dir + '/' + 40-hex hash + 17-byte mux suffix, at most 103 bytes: the
  // dir is at most 45 on every platform.
  const base = {
    platform: 'linux' as NodeJS.Platform,
    tmpdir: '/tmp',
    xdgRuntimeDir: undefined,
    uid: 1000,
    instance: 'abc',
  };
  const at = (length: number) => `/${'u'.repeat(length - '/ssh'.length - 1)}`;

  it('allows 49-byte dirs on Linux and Windows and 45 on macOS, the BSDs and anything else', () => {
    expect(controlDirMaxBytes('linux')).toBe(49);
    expect(controlDirMaxBytes('win32')).toBe(49);
    expect(controlDirMaxBytes('darwin')).toBe(45);
    expect(controlDirMaxBytes('freebsd')).toBe(45);
    expect(controlDirMaxBytes('aix')).toBe(45);
  });

  for (const [platform, max] of [
    ['linux', 49],
    ['darwin', 45],
    ['freebsd', 45],
  ] as const) {
    it(`on ${platform}, uses <userData>/ssh at ${max} bytes and moves on at ${max + 1}`, () => {
      expect(controlDir({ ...base, platform, userData: at(max), join })).toBe(`${at(max)}/ssh`);
      expect(controlDir({ ...base, platform, userData: at(max + 1), join })).toBe(
        '/tmp/conduit-ssh-1000-abc',
      );
    });
  }

  it('on Windows, keeps a 49-byte <userData>\\ssh, since it has no /tmp fallback', () => {
    const userData = `C:\\${'u'.repeat(49 - 'C:\\'.length - '\\ssh'.length)}`;
    const win = {
      ...base,
      platform: 'win32' as const,
      tmpdir: 'C:\\T'.repeat(20),
      join: win32.join,
    };
    expect(controlDir({ ...win, userData })).toBe(`${userData}\\ssh`);
    expect(controlDir({ ...win, userData: `${userData}u` })).toBeNull();
  });

  it('keeps a userData with a space when it fits', () => {
    expect(controlDir({ ...base, userData: '/home/First Last/.c', join })).toBe(
      '/home/First Last/.c/ssh',
    );
  });

  it('prefers XDG_RUNTIME_DIR over tmpdir when userData is too long', () => {
    expect(controlDir({ ...base, userData: at(60), xdgRuntimeDir: '/run/user/1000', join })).toBe(
      '/run/user/1000/conduit-ssh-abc',
    );
  });

  it('skips a dir with ${ in it, which ssh would expand', () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal ${ in a path is the input under test
    expect(controlDir({ ...base, userData: '/home/a${b}', join })).toBe(
      '/tmp/conduit-ssh-1000-abc',
    );
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal ${ in a path is the input under test
    expect(controlDir({ ...base, userData: at(60), xdgRuntimeDir: '/run/${X}', join })).toBe(
      '/tmp/conduit-ssh-1000-abc',
    );
  });

  it('skips a relative or ~ TMPDIR, which ssh and mkdir would resolve differently', () => {
    for (const tmpdir of ['tmp', '~/t', './t']) {
      expect(controlDir({ ...base, tmpdir, userData: at(60), join })).toBe(
        '/tmp/conduit-ssh-1000-abc',
      );
    }
  });

  it('accepts a Windows drive or UNC userData with a space', () => {
    const win = { ...base, platform: 'win32' as const, join: win32.join };
    expect(controlDir({ ...win, userData: 'C:\\Users\\First Last\\Conduit' })).toBe(
      'C:\\Users\\First Last\\Conduit\\ssh',
    );
    expect(controlDir({ ...win, userData: '\\\\srv\\home\\c' })).toBe('\\\\srv\\home\\c\\ssh');
    expect(controlDir({ ...win, userData: 'Users\\c', tmpdir: 'T' })).toBeNull();
  });

  it('ignores a relative XDG_RUNTIME_DIR', () => {
    expect(controlDir({ ...base, userData: at(60), xdgRuntimeDir: 'run/user', join })).toBe(
      '/tmp/conduit-ssh-1000-abc',
    );
  });

  it('names the shared fallbacks with the uid', () => {
    expect(controlDir({ ...base, uid: 4242, userData: at(60), join })).toBe(
      '/tmp/conduit-ssh-4242-abc',
    );
  });

  it('falls back to /tmp when TMPDIR is too long', () => {
    expect(controlDir({ ...base, tmpdir: 'T'.repeat(30), userData: at(60), join })).toBe(
      '/tmp/conduit-ssh-1000-abc',
    );
  });

  it('always has a /tmp fallback that fits on posix, even for the largest uid', () => {
    // The real instance is a 16-hex digest (instance-digest.ts); 2^32 - 1 is the largest uid.
    const dir = controlDir({
      ...base,
      platform: 'darwin',
      uid: 4294967295,
      instance: 'f'.repeat(16),
      userData: at(60),
      tmpdir: 'T'.repeat(60),
      join,
    });
    expect(dir).toBe(`/tmp/conduit-ssh-4294967295-${'f'.repeat(16)}`);
    expect(new TextEncoder().encode(dir ?? '').length).toBeLessThanOrEqual(
      controlDirMaxBytes('darwin'),
    );
  });

  it('returns null on Windows when no candidate fits, since it has no /tmp fallback', () => {
    expect(
      controlDir({ ...base, platform: 'win32', tmpdir: 'T'.repeat(30), userData: at(60), join }),
    ).toBeNull();
  });

  describe('on a Mac', () => {
    // userData and TMPDIR shaped like a real Mac's; both are too long.
    const mac = {
      ...base,
      platform: 'darwin' as const,
      uid: 501,
      instance: '0123456789abcdef',
      userData: '/Users/someone/Library/Application Support/Conduit',
      tmpdir: '/var/folders/5k/9j8x3zwd1bq1w0x0q3k8l2hw0000gn/T',
      join,
    };

    it('falls back to a per-user dir under /tmp', () => {
      expect(controlDir(mac)).toBe('/tmp/conduit-ssh-501-0123456789abcdef');
    });

    it('still prefers XDG_RUNTIME_DIR when it is set and fits', () => {
      expect(controlDir({ ...mac, xdgRuntimeDir: '/tmp/cx' })).toBe(
        '/tmp/cx/conduit-ssh-0123456789abcdef',
      );
    });
  });

  it('counts bytes, not characters', () => {
    // 24 characters but 46 bytes: the dir is 50 bytes once '/ssh' is added, one past Linux's 49.
    const userData = `/${'é'.repeat(22)}x`;
    expect(userData.length + '/ssh'.length).toBeLessThanOrEqual(49);
    expect(new TextEncoder().encode(userData).length + '/ssh'.length).toBe(50);
    expect(controlDir({ ...base, userData, join })).toBe('/tmp/conduit-ssh-1000-abc');
  });
});

describe('classifySshFailure', () => {
  const cases: [string, number | null, string, unknown][] = [
    ['bridge no_server', 3, 'conduit-bridge: no_server', { code: 'bridge_no_server' }],
    ['bridge no_secret', 3, 'conduit-bridge: no_secret', { code: 'bridge_no_secret' }],
    ['bridge refused', 3, 'conduit-bridge: refused', { code: 'bridge_refused' }],
    [
      'bridge untrusted endpoint',
      3,
      'conduit-bridge: untrusted_endpoint',
      { code: 'bridge_untrusted_endpoint' },
    ],
    [
      'host key changed',
      255,
      'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!',
      { code: 'ssh_needs_person', reason: 'host_key_changed' },
    ],
    [
      'host key verification failed',
      255,
      'Host key verification failed.',
      { code: 'ssh_needs_person', reason: 'host_key_unknown' },
    ],
    [
      'no host key known',
      255,
      'No ECDSA host key is known for vm and you have requested strict checking.',
      { code: 'ssh_needs_person', reason: 'host_key_unknown' },
    ],
    [
      'passphrase',
      255,
      'Enter passphrase for key /home/u/.ssh/id_ed25519:',
      { code: 'ssh_needs_person', reason: 'passphrase' },
    ],
    ['password', 255, 'vm@10.0.0.2 password:', { code: 'ssh_needs_person', reason: 'password' }],
    ['verification code', 255, 'Verification code:', { code: 'ssh_needs_person', reason: 'mfa' }],
    ['one-time password', 255, 'Enter one-time code:', { code: 'ssh_needs_person', reason: 'mfa' }],
    [
      'keyboard-interactive',
      255,
      'keyboard-interactive auth failed',
      { code: 'ssh_needs_person', reason: 'mfa' },
    ],
    ['permission denied', 255, 'vm: Permission denied (publickey).', { code: 'ssh_auth_failed' }],
    [
      'permission denied, password method',
      255,
      'user@vm: Permission denied (publickey,password).',
      { code: 'ssh_auth_failed' },
    ],
    [
      'permission denied, keyboard-interactive method',
      255,
      'Permission denied (publickey,keyboard-interactive).',
      { code: 'ssh_auth_failed' },
    ],
    [
      'could not resolve',
      255,
      'ssh: Could not resolve hostname nope: Name or service not known',
      {
        code: 'ssh_unreachable',
        detail: 'ssh: Could not resolve hostname nope: Name or service not known',
      },
    ],
    [
      'connection timed out',
      255,
      'ssh: connect to host 10.0.0.9 port 22: Connection timed out',
      {
        code: 'ssh_unreachable',
        detail: 'ssh: connect to host 10.0.0.9 port 22: Connection timed out',
      },
    ],
    [
      'connection refused',
      255,
      'ssh: connect to host vm port 22: Connection refused',
      {
        code: 'ssh_unreachable',
        detail: 'ssh: connect to host vm port 22: Connection refused',
      },
    ],
    [
      'no route to host',
      255,
      'ssh: connect to host 10.0.0.9 port 22: No route to host',
      {
        code: 'ssh_unreachable',
        detail: 'ssh: connect to host 10.0.0.9 port 22: No route to host',
      },
    ],
    [
      'network unreachable',
      255,
      'ssh: connect to host 10.0.0.9 port 22: Network is unreachable',
      {
        code: 'ssh_unreachable',
        detail: 'ssh: connect to host 10.0.0.9 port 22: Network is unreachable',
      },
    ],
    [
      'server not responding',
      255,
      'ssh: Timeout, server 10.0.0.9 not responding.',
      {
        code: 'ssh_unreachable',
        detail: 'ssh: Timeout, server 10.0.0.9 not responding.',
      },
    ],
  ];

  it.each(cases)('maps %s', (_name, code, stderr, expected) => {
    expect(classifySshFailure(code, stderr)).toEqual(expected);
  });

  it('matches case-insensitively', () => {
    expect(classifySshFailure(255, 'host key VERIFICATION FAILED.')).toEqual({
      code: 'ssh_needs_person',
      reason: 'host_key_unknown',
    });
  });

  it('maps an unrecognised non-zero exit to ssh_failed with the last stderr line', () => {
    expect(classifySshFailure(2, 'first line\nsecond line\n')).toEqual({
      code: 'ssh_failed',
      detail: 'second line',
    });
  });

  it('caps the ssh_failed detail at 200 characters', () => {
    const failure = classifySshFailure(2, 'x'.repeat(500));
    expect(failure).toEqual({ code: 'ssh_failed', detail: 'x'.repeat(200) });
  });

  it('does not read a remote EACCES line as an auth failure', () => {
    expect(classifySshFailure(2, 'EACCES: permission denied, open /x/y')).toEqual({
      code: 'ssh_failed',
      detail: 'EACCES: permission denied, open /x/y',
    });
    expect(classifySshFailure(127, 'bash: /x/node: Permission denied')).toEqual({
      code: 'ssh_failed',
      detail: 'bash: /x/node: Permission denied',
    });
  });

  it('returns null for exit 0 with empty stderr', () => {
    expect(classifySshFailure(0, '')).toBeNull();
  });
});

describe('readE2eSshArgsPrefix', () => {
  it('reads a JSON string array only in e2e mode', () => {
    const raw = '["/repo/test/e2e/fixtures/fake-ssh.cjs"]';
    expect(readE2eSshArgsPrefix(raw, true)).toEqual({
      kind: 'prefix',
      argv: ['/repo/test/e2e/fixtures/fake-ssh.cjs'],
    });
    // Production never reads the variable: the ssh argv is fixed (plan 4.2.1).
    expect(readE2eSshArgsPrefix(raw, false)).toEqual({ kind: 'none' });
  });

  it('is none when unset', () => {
    expect(readE2eSshArgsPrefix(undefined, true)).toEqual({ kind: 'none' });
  });

  it('refuses anything that is not a JSON array of strings', () => {
    for (const raw of ['not json', '"a string"', '{"a":1}', '["ok", 3]', '[null]']) {
      expect(readE2eSshArgsPrefix(raw, true)).toEqual({ kind: 'invalid' });
    }
  });
});

describe('personSshArgv', () => {
  it('opens a master on the given ControlPath, with no batch mode, no -T and no forwarding', () => {
    expect(personSshArgv({ target: 'vm', controlPath: '/d/%C' })).toEqual([
      '-o',
      'ControlMaster=yes',
      '-S',
      '/d/%C',
      '-o',
      'ControlPersist=8h',
      '-o',
      'ClearAllForwardings=yes',
      '-o',
      'ForwardAgent=no',
      '-o',
      'ForwardX11=no',
      '--',
      'vm',
    ]);
  });

  it('puts the target after -- and nothing after it, so no remote command is ever sent', () => {
    const argv = personSshArgv({ target: 'user@host:22', controlPath: '/d/%C' });
    expect(Array.isArray(argv)).toBe(true);
    const list = argv as string[];
    expect(list.at(-1)).toBe('user@host:22');
    expect(list.at(-2)).toBe('--');
    expect(list).not.toContain('-T');
    expect(list).not.toContain('BatchMode=yes');
  });

  it('refuses a target a leading dash would read as an option', () => {
    expect(personSshArgv({ target: '-oProxyCommand=x', controlPath: '/d/%C' })).toEqual({
      error: 'bad_target',
    });
  });

  it('refuses a target with shell metacharacters or a space', () => {
    for (const target of ['a;rm -rf x', 'a b', '']) {
      expect(personSshArgv({ target, controlPath: '/d/%C' })).toEqual({ error: 'bad_target' });
    }
  });
});

describe('setupSshArgv', () => {
  it('is the pane options plus -t before --, then the target and the command', () => {
    expect(
      setupSshArgv({
        target: 'vm',
        controlPath: '/u/ssh/%C',
        command: 'claude; read _',
      }),
    ).toEqual([
      '-o',
      'ControlMaster=yes',
      '-S',
      '/u/ssh/%C',
      '-o',
      'ControlPersist=8h',
      '-o',
      'ClearAllForwardings=yes',
      '-o',
      'ForwardAgent=no',
      '-o',
      'ForwardX11=no',
      '-t',
      '--',
      'vm',
      'claude; read _',
    ]);
  });

  it('refuses a target a leading dash would read as an option, with bad_target', () => {
    expect(
      setupSshArgv({ target: '-oProxyCommand=x', controlPath: '/u/ssh/%C', command: 'claude' }),
    ).toEqual({ error: 'bad_target' });
  });
});
