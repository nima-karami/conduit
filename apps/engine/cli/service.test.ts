import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { login } from './login';
import { createService } from './service';
import { linux } from './service-linux';
import { macos } from './service-macos';
import { windows } from './service-windows';
import { createUpdate } from './update';

it('an engine update never leaves Desktop without local work', async () => {
  const desktop = vi.fn(async () => ({ ok: true as const, value: undefined }));
  const lite = vi.fn();
  const update = createUpdate({ form: 'full', desktop, lite });
  expect((await update('1.0.2')).ok).toBe(true);
  expect(desktop).toHaveBeenCalledWith('1.0.2');
  expect(lite).not.toHaveBeenCalled();
  expect((await createUpdate({ form: 'full', lite })('1.0.2')).ok).toBe(false);
  expect(lite).not.toHaveBeenCalled();
});
it('writes a user unit and disables future starts without killing sessions', async () => {
  const home = await mkdtemp(join(tmpdir(), 'user space '));
  try {
    const unit = linux(home, join(home, 'bin/conduit'), 'test', false);
    const service = createService(unit, true);
    expect(await service.get()).toBe(false);
    await service.set(true);
    expect(await service.get()).toBe(true);
    expect(await readFile(unit.path, 'utf8')).toContain('KillMode=process');
    expect(unit.boot).toContain('loginctl enable-linger');
    expect(linux(home, '/bin/conduit', 'test', true).boot).toBeNull();
    await service.set(false);
    expect(await service.get()).toBe(false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
it('writes the Windows task as the UTF-16 that schtasks reads', async () => {
  const home = await mkdtemp(join(tmpdir(), 'task-'));
  try {
    const plan = windows(home, 'C:/a/conduit.cmd', 'PC\\Zoë');
    await createService(plan, true).set(true);
    const file = await readFile(plan.path);
    expect([...file.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(file.toString('utf16le')).toBe(plan.text);
    expect(plan.text).toContain('encoding="UTF-16"');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
it('uses a per-user login item and prints a single boot command', () => {
  const mac = macos('/home/a', '/a & b/conduit', 'a', 501);
  expect(mac.text).toContain('/a &amp; b/conduit');
  expect(mac.boot).toContain('sudo');
  const win = windows('C:/a', 'C:/a b/conduit.cmd', 'host\\test');
  expect(win.text).toContain('LogonTrigger');
  expect(win.boot).toContain('AtStartup');
});
it('escapes systemd specifiers and quotes while preserving the config directory and live terminals', () => {
  const unit = linux(
    '/home/X',
    '/home/50%/"$HOME"/conduit',
    "o'connor",
    false,
    '/config/$profile/50%',
  );
  expect(unit.text).toContain('ExecStart=:/bin/sh "/home/50%%/\\"$HOME\\"/conduit" status');
  expect(unit.text).toContain('Environment="XDG_CONFIG_HOME=/config/$profile/50%%"');
  expect(unit.boot).toBe("loginctl enable-linger 'o'\\''connor'");
  expect(unit.disable.flat()).not.toContain('--now');
  expect(unit.disable.flat()).not.toContain('stop');
  expect(unit.text).toContain('KillMode=process');
});
it('preserves special characters in the root plist and prints its removal command', async () => {
  const plan = macos("/home/O'Brien/$&", '/a & b/conduit', "o'brien", 501, '/config/&me');
  expect(plan.boot).toContain("O'\\''Brien/$&amp;");
  expect(plan.boot).toContain('<key>XDG_CONFIG_HOME</key><string>/config/&amp;me</string>');
  expect(plan.text).toContain('<key>XDG_CONFIG_HOME</key><string>/config/&amp;me</string>');
  const home = await mkdtemp(join(tmpdir(), 'daemon-'));
  try {
    const root = join(home, 'root.plist');
    const service = createService(
      { ...plan, path: join(home, 'agent.plist'), daemon: { ...plan.daemon, path: root } },
      true,
    );
    await writeFile(root, plan.daemon.text);
    expect(await service.get()).toBe(true);
    await expect(service.set(false)).rejects.toThrow(/sudo launchctl bootout system/);
    expect(await service.get()).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
it('preserves spaces, apostrophes and percent names in a Windows task', () => {
  const w = windows(
    'C:\\Users\\Jane Doe',
    "C:\\Users\\O'Brien\\%TEMP%\\conduit.cmd",
    "PC\\O'Brien",
  );
  expect(w.text.charCodeAt(0)).toBe(0xfeff);
  expect(w.boot).toContain("'PC\\O''Brien'");
  expect(w.text).not.toContain('%TEMP%');
  expect(w.text).toContain('powershell.exe');
  expect(w.disable.flat()).not.toContain('/End');
});

it('rejects a Connect address or existing membership at a different origin', async () => {
  const api = {
    state: vi
      .fn()
      .mockResolvedValueOnce({ state: 'signed_out' })
      .mockResolvedValueOnce({ state: 'connected', origin: 'https://other.example' }),
    join: vi.fn().mockResolvedValue({
      code: 'abcd',
      verifyUrl: 'https://other.example/abcd',
      expiresAt: Date.now() + 5000,
    }),
    leave: vi.fn(),
  };
  await expect(login(api, 'https://cloud.test', vi.fn(), async () => {})).rejects.toThrow(
    'Unexpected Connect origin',
  );
  await expect(login(api, 'https://cloud.test', vi.fn(), async () => {})).rejects.toThrow(
    'another Cloud',
  );
  expect(api.join).toHaveBeenCalledOnce();
});

it('starts a quoted path through sh and disables it through the service manager', async () => {
  const home = await mkdtemp(join(tmpdir(), 'quote-'));
  try {
    const unit = linux(home, join(home, `O'Brien "50%" $HOME/conduit`), 'me', true);
    const file = join(home, 'conduit-lite.service');
    await writeFile(file, unit.text);
    const result = spawnSync('systemd-analyze', ['verify', '--man=no', file], { encoding: 'utf8' });
    if ((result.error as NodeJS.ErrnoException)?.code !== 'ENOENT')
      expect(result.status, result.stderr).toBe(0);
    const run = vi.fn(async (_args: string[]) => {});
    await createService(unit, false, run).set(false);
    expect(run).toHaveBeenCalledWith(['systemctl', '--user', 'disable', 'conduit-lite.service']);
  } finally {
    await rm(home, { recursive: true });
  }
});
it('keeps curly quotes literal and leaves an unset macOS config home unset', () => {
  const win = windows('C:/Users/O’Brien', 'C:/Users/O’Brien/conduit.cmd', 'PC\\O’Brien');
  expect(win.text).toContain('O’’Brien');
  expect(win.boot).toContain('O’’Brien');
  const plan = macos('/Users/me', '/cmd', 'me', 501);
  expect(plan.text).not.toContain('XDG_CONFIG_HOME');
  expect(plan.daemon.text).not.toContain('XDG_CONFIG_HOME');
});
