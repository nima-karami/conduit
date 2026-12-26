import { afterEach, expect, it, vi } from 'vitest';
import { installBrowserShell, post, readChangelog, subscribe } from '../bridge';
import { clearDirty, updateDirty } from '../editor/dirty-store';

const notes = '## [1.10.0]\n- New\n## [1.9.0]\n- Older';
let dispose = () => {};
afterEach(() => {
  dispose();
  clearDirty('file');
  vi.unstubAllGlobals();
});
function start(version = '1.9.0', previous?: string) {
  const fetch = vi.fn(async () => Response.json({ version: '1.10.0', changelog: notes }));
  const reload = vi.fn();
  const store = new Map<string, string>();
  const storage = {
    getItem: vi.fn(() => previous ?? null),
    setItem: vi.fn((k: string, v: string) => store.set(k, v)),
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('location', { reload });
  vi.stubGlobal('fetch', fetch);
  const events = vi.fn();
  const off = installBrowserShell(version);
  const stop = subscribe(events);
  dispose = () => {
    stop();
    off();
  };
  return { events, fetch, reload, storage };
}
it('reads the deployed history and allows retry after a missing asset or an HTML fallback', async () => {
  const { fetch } = start();
  fetch
    .mockResolvedValueOnce(new Response('', { status: 404 }))
    .mockResolvedValueOnce(new Response('<html>fallback</html>'));
  await expect(readChangelog()).rejects.toThrow();
  await expect(readChangelog()).rejects.toThrow();
  expect(await readChangelog()).toBe(notes);
  expect(fetch).toHaveBeenCalledWith(
    '/releases.json',
    expect.objectContaining({ cache: 'no-store', redirect: 'error' }),
  );
});
it('checks for a newer deployment and reloads only after saving changes', async () => {
  const { events, reload } = start();
  post({ type: 'updateCheck' });
  expect(events).toHaveBeenCalledWith({ type: 'updateStatus', status: 'checking' }, null);
  await vi.waitFor(() =>
    expect(events).toHaveBeenCalledWith(
      { type: 'updateStatus', status: 'ready', version: '1.10.0', releaseNotes: '- New' },
      null,
    ),
  );
  updateDirty('file', 'old', 'edited');
  post({ type: 'updateRelaunch' });
  expect(reload).not.toHaveBeenCalled();
  expect(events).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'error', message: expect.stringMatching(/save/i) }),
    null,
  );
  clearDirty('file');
  post({ type: 'updateRelaunch' });
  expect(reload).toHaveBeenCalledOnce();
});
it('shows a retryable check failure, then up to date and never offers a downgrade', async () => {
  const { events, fetch, reload } = start('1.10.0');
  fetch.mockRejectedValueOnce(Error('offline'));
  post({ type: 'updateCheck' });
  await vi.waitFor(() =>
    expect(events).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'updateStatus', status: 'error' }),
      null,
    ),
  );
  post({ type: 'updateCheck' });
  await vi.waitFor(() =>
    expect(events).toHaveBeenCalledWith({ type: 'updateStatus', status: 'up-to-date' }, null),
  );
  fetch.mockResolvedValueOnce(Response.json({ version: '1.9.0', changelog: notes }));
  post({ type: 'updateCheck' });
  await vi.waitFor(() => expect(events.mock.calls.at(-1)?.[0].status).toBe('up-to-date'));
  post({ type: 'updateRelaunch' });
  expect(reload).not.toHaveBeenCalled();
});
it('records first use quietly and without downloading the entire changelog', () => {
  const { storage, events, fetch } = start();
  post({ type: 'getReleaseNotes' });
  expect(storage.setItem).toHaveBeenCalledWith(expect.any(String), '1.9.0');
  expect(fetch).not.toHaveBeenCalled();
  expect(events).toHaveBeenCalledWith(expect.objectContaining({ showToast: false }), null);
});
it('announces a new release once the version has changed and acknowledges only the offered version', async () => {
  const { storage, events } = start('1.10.0', '1.9.0');
  post({ type: 'getReleaseNotes' });
  await vi.waitFor(() =>
    expect(events).toHaveBeenCalledWith(
      { type: 'releaseNotes', version: '1.10.0', notes: '- New', showToast: true },
      null,
    ),
  );
  post({ type: 'releaseNotesShown', version: '1.9.0' });
  expect(storage.setItem).not.toHaveBeenCalled();
  post({ type: 'releaseNotesShown', version: '1.10.0' });
  expect(storage.setItem).toHaveBeenCalledWith(expect.any(String), '1.10.0');
});

it('ignores pending release and check replies after the shell closes', async () => {
  const { fetch, events } = start('1.10.0', '1.9.0');
  post({ type: 'getReleaseNotes' });
  post({ type: 'updateCheck' });
  post({ type: 'updateCheck' });
  expect(fetch).toHaveBeenCalledTimes(2);
  dispose();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(events.mock.calls.map(([event]) => event.status)).toEqual(['checking']);
});

it('keeps history available when the browser disables storage', async () => {
  const { storage, events } = start();
  storage.getItem.mockImplementation(() => {
    throw Error('disabled');
  });
  post({ type: 'getReleaseNotes' });
  expect(events).toHaveBeenCalledWith(expect.objectContaining({ showToast: false }), null);
  expect(await readChangelog()).toBe(notes);
});
