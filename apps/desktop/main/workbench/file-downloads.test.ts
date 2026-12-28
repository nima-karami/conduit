import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { installFileDownloads } from './file-downloads';

const { handle, save } = vi.hoisted(() => ({ handle: vi.fn(), save: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: { handle }, dialog: { showSaveDialog: save } }));

it('keeps file bytes staged until finish, and cancel leaves the old bytes in place', async () => {
  const folder = testTempDir('file-download-');
  const target = path.join(folder, 'Résumé.txt');
  writeFileSync(target, 'old');
  save.mockResolvedValue({ canceled: false, filePath: target });
  const win = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false }),
  });
  const failed = vi.fn();
  installFileDownloads(
    (event) => (event.sender === win.webContents ? (win as unknown as BrowserWindow) : undefined),
    failed,
  );
  const run = handle.mock.calls[0][1];
  const invoke = (op: object) => run({ sender: win.webContents }, op);
  expect(await run({ sender: {} }, { op: 'start', name: 'Résumé.txt', size: 3 })).toMatchObject({
    ok: false,
  });

  const first = await invoke({ op: 'start', name: 'Résumé.txt', size: 3 });
  expect(first).toMatchObject({ ok: true, id: expect.any(String) });
  expect(await invoke({ op: 'write', id: first.id, base64: 'bmV3' })).toEqual({ ok: true });
  expect(readFileSync(target, 'utf8')).toBe('old');
  expect(readdirSync(folder)).toHaveLength(2);
  expect(await invoke({ op: 'cancel', id: first.id })).toEqual({ ok: true });
  expect(readdirSync(folder)).toEqual(['Résumé.txt']);
  expect(readFileSync(target, 'utf8')).toBe('old');

  const second = await invoke({ op: 'start', name: 'Résumé.txt', size: 3 });
  expect(await invoke({ op: 'write', id: second.id, base64: 'bmV3' })).toEqual({ ok: true });
  expect(await invoke({ op: 'finish', id: second.id })).toEqual({ ok: true });
  expect(readFileSync(target, 'utf8')).toBe('new');
  expect(existsSync(path.join(folder, 'copy'))).toBe(false);
  expect(readdirSync(folder)).toEqual(['Résumé.txt']);

  const abandoned = await invoke({ op: 'start', name: 'Résumé.txt', size: 6 });
  expect(await invoke({ op: 'write', id: abandoned.id, base64: 'bmV3' })).toEqual({ ok: true });
  win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  await vi.waitFor(() => expect(readdirSync(folder)).toEqual(['Résumé.txt']));
  expect(readFileSync(target, 'utf8')).toBe('new');
  expect(failed).not.toHaveBeenCalled();

  const short = await invoke({ op: 'start', name: 'Résumé.txt', size: 6 });
  expect(await invoke({ op: 'finish', id: short.id })).toMatchObject({ ok: false });
  expect(failed).toHaveBeenLastCalledWith(new Error('The download is incomplete.'));
  save.mockResolvedValue({ canceled: false, filePath: path.join(folder, 'gone', 'a.txt') });
  expect(await invoke({ op: 'start', name: 'a.txt', size: 1 })).toMatchObject({ ok: false });
  expect(failed).toHaveBeenLastCalledWith(expect.objectContaining({ code: 'ENOENT' }));
  expect(failed).toHaveBeenCalledTimes(2);
});
