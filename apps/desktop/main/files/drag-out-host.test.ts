import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type {
  OutgoingFolders,
  OutgoingVerdict,
} from '../../../../packages/workspace/files/outgoing-paths';
import type { HostToWebview, WebviewToHost } from '../../../../packages/workspace/protocol';
import { osFileClipboardSupported } from '../../../../packages/workspace/workbench/drag-out-policy';
import { DRAG_DOWNLOAD_TTL_MS } from '../workbench/drag-download-gate';
import { decodeClipboardStdin } from '../workbench/os-clipboard-payload';
import { createDragOutHost, type DragOutHostDeps, type DragOutProbes } from './drag-out-host';
import type { OsFileClipboard } from './os-file-clipboard';

const FOLDERS: OutgoingFolders = { present: ['/w/home'], missing: [] };
const APP_CONTENTS = 7;
const APP_WINDOW = 1;
const OTHER_CONTENTS = 8;
const OTHER_WINDOW = 2;
// Host-native absolute paths, so fileURLToPath round-trips them on CI's Linux and on win32 alike.
const HOME = path.join(tmpdir(), 'dl-home');
const A = path.join(HOME, 'a.txt');
const B = path.join(HOME, 'b.txt');
const urlOf = (p: string) => pathToFileURL(p).href;

function setup(over: Partial<DragOutHostDeps> = {}) {
  const execute = vi.fn<OsFileClipboard['execute']>(async () => ({ ok: true }));
  const log = vi.fn();
  let clock = 1_000;
  let probes: DragOutProbes | undefined;
  const installProbes = vi.fn((p: DragOutProbes) => {
    probes = p;
  });
  const deps: DragOutHostDeps = {
    platform: 'darwin',
    e2e: false,
    systemRoot: 'C:\\Windows',
    appWindowIdFor: (cid) =>
      cid === APP_CONTENTS ? APP_WINDOW : cid === OTHER_CONTENTS ? OTHER_WINDOW : undefined,
    sessionFolders: (sid, wid) => (sid === 's1' && wid === APP_WINDOW ? FOLDERS : undefined),
    validate: (paths): OutgoingVerdict => ({ ok: true, paths: paths as string[] }),
    clipboard: { execute },
    startNativeDrag: vi.fn(),
    installProbes,
    log,
    windowFolders: () => ({ present: [HOME], missing: [] }),
    isDirectory: () => false,
    realpath: (p) => p,
    now: () => clock,
    ...over,
  };
  const host = createDragOutHost(deps);
  const replies: HostToWebview[] = [];
  const ctx = (senderContentsId = APP_CONTENTS) => ({
    senderContentsId,
    trustedSender: true,
    reply: (m: HostToWebview) => replies.push(m),
  });
  const advance = (ms: number) => {
    clock += ms;
  };
  return { host, replies, ctx, execute, log, installProbes, probes: () => probes, advance };
}

const copyMsg = (
  paths: string[] = ['/w/home/a.txt'],
  over: Partial<Extract<WebviewToHost, { type: 'fs:copyToOsClipboard' }>> = {},
): Extract<WebviewToHost, { type: 'fs:copyToOsClipboard' }> => ({
  type: 'fs:copyToOsClipboard',
  requestId: 3,
  sessionId: 's1',
  paths,
  ...over,
});

describe('DragOutHost.copyToOsClipboard', () => {
  it('guest sender dropped', async () => {
    const t = setup();
    await t.host.copyToOsClipboard(copyMsg(), t.ctx(99));
    expect(t.replies).toEqual([]);
    expect(t.execute).not.toHaveBeenCalled();
    expect(t.log).toHaveBeenCalledWith('warn', expect.any(String), expect.anything());
  });

  it('non-number requestId: logged, nothing replied', async () => {
    const t = setup();
    await t.host.copyToOsClipboard(
      copyMsg(undefined, { requestId: 'x' as unknown as number }),
      t.ctx(),
    );
    expect(t.replies).toEqual([]);
    expect(t.log).toHaveBeenCalledWith('warn', expect.any(String), expect.anything());
  });

  it('session of another window → unknown-session', async () => {
    const t = setup({ sessionFolders: () => undefined });
    await t.host.copyToOsClipboard(copyMsg(), t.ctx());
    expect(t.replies).toEqual([
      { type: 'fs:osClipboardResult', requestId: 3, ok: false, reason: 'unknown-session' },
    ]);
    expect(t.execute).not.toHaveBeenCalled();
  });

  it('validates against the owned session folders', async () => {
    const validate = vi.fn((): OutgoingVerdict => ({ ok: true, paths: ['/w/home/a.txt'] }));
    const t = setup({ validate });
    await t.host.copyToOsClipboard(copyMsg(), t.ctx());
    expect(validate).toHaveBeenCalledWith(['/w/home/a.txt'], FOLDERS);
  });

  it('refusal carries reason+path', async () => {
    const t = setup({
      validate: () => ({ ok: false, reason: 'outside-folders', path: '/etc/passwd' }),
    });
    await t.host.copyToOsClipboard(copyMsg(['/etc/passwd']), t.ctx());
    expect(t.replies).toEqual([
      {
        type: 'fs:osClipboardResult',
        requestId: 3,
        ok: false,
        reason: 'outside-folders',
        path: '/etc/passwd',
      },
    ]);
    expect(t.execute).not.toHaveBeenCalled();
    expect(t.log).toHaveBeenCalledWith('warn', 'os clipboard refused', {
      reason: 'outside-folders',
      path: '/etc/passwd',
    });
  });

  it('executes the validated paths, not the requested ones', async () => {
    const t = setup({ validate: () => ({ ok: true, paths: ['/w/home/d'] }) });
    await t.host.copyToOsClipboard(copyMsg(['/w/home/d', '/w/home/d/x']), t.ctx());
    expect(t.execute).toHaveBeenCalledTimes(1);
    const payload = t.execute.mock.calls[0][0];
    expect(payload.kind === 'plist' && payload.xml).toContain('<string>/w/home/d</string>');
    expect(payload.kind === 'plist' && payload.xml).not.toContain('/w/home/d/x');
    expect(t.replies).toEqual([{ type: 'fs:osClipboardResult', requestId: 3, ok: true }]);
  });

  it('e2e records the payload and never executes', async () => {
    const t = setup({ e2e: true, platform: 'darwin' });
    await t.host.copyToOsClipboard(copyMsg(['/w/home/ünï 日本.txt']), t.ctx());
    expect(t.execute).not.toHaveBeenCalled();
    expect(t.probes()?.clipboard).toEqual([
      {
        payload: {
          kind: 'plist',
          format: 'NSFilenamesPboardType',
          xml: expect.stringContaining('<string>/w/home/ünï 日本.txt</string>'),
        },
      },
    ]);
    expect(t.replies).toEqual([{ type: 'fs:osClipboardResult', requestId: 3, ok: true }]);
  });

  it('e2e powershell entry carries the decoded stdin paths', async () => {
    const t = setup({ e2e: true, platform: 'win32' });
    await t.host.copyToOsClipboard(copyMsg(['C:\\w\\ünï 日本.txt']), t.ctx());
    expect(t.execute).not.toHaveBeenCalled();
    const entry = t.probes()?.clipboard[0];
    if (osFileClipboardSupported('win32')) {
      expect(entry?.payload.kind).toBe('powershell');
      expect(entry?.stdinPaths).toEqual(['C:\\w\\ünï 日本.txt']);
      if (entry?.payload.kind === 'powershell') {
        expect(decodeClipboardStdin(entry.payload.spawn.stdin)).toEqual(entry.stdinPaths);
      }
    } else {
      expect(entry).toBeUndefined();
      expect(t.replies).toEqual([
        { type: 'fs:osClipboardResult', requestId: 3, ok: false, reason: 'unsupported' },
      ]);
    }
  });

  it('installProbes only under e2e', () => {
    expect(setup({ e2e: false }).installProbes).not.toHaveBeenCalled();
    const t = setup({ e2e: true });
    expect(t.installProbes).toHaveBeenCalledTimes(1);
    expect(t.probes()).toEqual({ clipboard: [], download: [], native: [] });
  });

  it('a superseded write is logged at info, not warn', async () => {
    const t = setup();
    t.execute.mockResolvedValueOnce({ ok: false, detail: 'superseded' });
    await t.host.copyToOsClipboard(copyMsg(), t.ctx());
    expect(t.log).toHaveBeenCalledWith('info', 'os clipboard write superseded');
    expect(t.log.mock.calls.some(([lvl]) => lvl === 'warn')).toBe(false);
  });

  it('execute failure → failed with detail', async () => {
    const t = setup();
    t.execute.mockResolvedValueOnce({ ok: false, detail: 'timeout' });
    await t.host.copyToOsClipboard(copyMsg(), t.ctx());
    expect(t.replies).toEqual([
      {
        type: 'fs:osClipboardResult',
        requestId: 3,
        ok: false,
        reason: 'failed',
        detail: 'timeout',
      },
    ]);
    expect(t.log).toHaveBeenCalledWith('warn', expect.any(String), expect.anything());
  });

  it('linux → unsupported, no execute', async () => {
    const t = setup({ platform: 'linux' });
    await t.host.copyToOsClipboard(copyMsg(), t.ctx());
    expect(t.execute).not.toHaveBeenCalled();
    expect(t.replies).toEqual([
      { type: 'fs:osClipboardResult', requestId: 3, ok: false, reason: 'unsupported' },
    ]);
  });
});

const arm = (p: unknown = A) =>
  ({ type: 'fs:armDragDownload', path: p }) as Extract<
    WebviewToHost,
    { type: 'fs:armDragDownload' }
  >;

describe('DragOutHost drag-download gate', () => {
  it('a non-file download is not ours to gate (the mermaid export is a blob: URL)', () => {
    const t = setup();
    expect(t.host.allowDownload('blob:file:///abc', APP_CONTENTS)).toBe(true);
    expect(t.host.allowDownload('https://example.com/x.zip', APP_CONTENTS)).toBe(true);
  });

  it('an armed file downloads once, from the window that armed it', () => {
    const t = setup();
    t.host.armDragDownload(arm(A), APP_CONTENTS);
    expect(t.host.allowDownload(urlOf(A), APP_CONTENTS)).toBe(true);
    expect(t.host.allowDownload(urlOf(A), APP_CONTENTS)).toBe(false);
  });

  it('a page-initiated file download (nothing armed) is refused and logged', () => {
    const t = setup();
    expect(t.host.allowDownload(urlOf(A), APP_CONTENTS)).toBe(false);
    expect(t.log).toHaveBeenCalledWith('warn', 'drag-download refused', { url: urlOf(A) });
  });

  it('another path than the armed one is refused', () => {
    const t = setup();
    t.host.armDragDownload(arm(A), APP_CONTENTS);
    expect(t.host.allowDownload(urlOf(B), APP_CONTENTS)).toBe(false);
  });

  it('another window cannot spend the grant', () => {
    const t = setup();
    t.host.armDragDownload(arm(A), APP_CONTENTS);
    expect(t.host.allowDownload(urlOf(A), OTHER_CONTENTS)).toBe(false);
  });

  it('a guest (or unknown contents) is refused, and cannot arm', () => {
    const t = setup();
    t.host.armDragDownload(arm(A), 99);
    expect(t.host.allowDownload(urlOf(A), 99)).toBe(false);
    expect(t.host.allowDownload(urlOf(A), APP_CONTENTS)).toBe(false);
  });

  it('a stale grant is refused', () => {
    const t = setup();
    t.host.armDragDownload(arm(A), APP_CONTENTS);
    t.advance(DRAG_DOWNLOAD_TTL_MS + 1);
    expect(t.host.allowDownload(urlOf(A), APP_CONTENTS)).toBe(false);
  });

  it('arming validates against the sender window folders; a refusal arms nothing', () => {
    const validate = vi.fn(
      (): OutgoingVerdict => ({ ok: false, reason: 'outside-folders', path: A }),
    );
    const windowFolders = vi.fn(() => ({ present: [HOME], missing: [] }));
    const t = setup({ validate, windowFolders });
    t.host.armDragDownload(arm(A), APP_CONTENTS);
    expect(windowFolders).toHaveBeenCalledWith(APP_WINDOW);
    expect(validate).toHaveBeenCalledWith([A], { present: [HOME], missing: [] });
    expect(t.log).toHaveBeenCalledWith('warn', 'drag-download arm refused', {
      reason: 'outside-folders',
      path: A,
    });
    expect(t.host.allowDownload(urlOf(A), APP_CONTENTS)).toBe(false);
  });

  it('a directory is never armed', () => {
    const t = setup({ isDirectory: () => true });
    t.host.armDragDownload(arm(HOME), APP_CONTENTS);
    expect(t.host.allowDownload(urlOf(HOME), APP_CONTENTS)).toBe(false);
  });

  it('a non-string path is dropped', () => {
    const validate = vi.fn((): OutgoingVerdict => ({ ok: true, paths: [A] }));
    const t = setup({ validate });
    t.host.armDragDownload(arm(42), APP_CONTENTS);
    expect(validate).not.toHaveBeenCalled();
  });

  it('compares realpaths: a link swapped in after arming is refused', () => {
    let target = A;
    const t = setup({ realpath: (p) => (p === A ? target : p) });
    t.host.armDragDownload(arm(A), APP_CONTENTS);
    target = path.join(tmpdir(), 'elsewhere', 'secret.txt');
    expect(t.host.allowDownload(urlOf(A), APP_CONTENTS)).toBe(false);
  });

  it('arms the validated spelling, not the requested one', () => {
    const t = setup({ validate: () => ({ ok: true, paths: [A] }) });
    t.host.armDragDownload(arm(`${HOME}/./a.txt`), APP_CONTENTS);
    expect(t.host.allowDownload(urlOf(A), APP_CONTENTS)).toBe(true);
  });

  it('a malformed file URL is refused', () => {
    const t = setup();
    t.host.armDragDownload(arm(A), APP_CONTENTS);
    expect(t.host.allowDownload('file://', APP_CONTENTS)).toBe(false);
    expect(t.host.allowDownload('not a url', APP_CONTENTS)).toBe(false);
  });

  it('e2e records every arm and download decision', () => {
    const t = setup({ e2e: true });
    t.host.armDragDownload(arm(A), APP_CONTENTS);
    t.host.allowDownload(urlOf(B), APP_CONTENTS);
    t.host.allowDownload(urlOf(A), APP_CONTENTS);
    expect(t.probes()?.download).toEqual([
      { kind: 'arm', path: A, accepted: true },
      { kind: 'download', url: urlOf(B), allowed: false },
      { kind: 'download', url: urlOf(A), allowed: true },
    ]);
  });
});

describe('native Files drag', () => {
  const request = {
    type: 'fs:startNativeDrag',
    dragId: 'native',
    sessionId: 's1',
    paths: [A],
  } as const;

  it('refuses a subframe even when its webContents belongs to the session owner', () => {
    const startNativeDrag = vi.fn();
    const { host, ctx, replies, log } = setup({ startNativeDrag });
    host.startNativeDrag({ ...request, paths: [A] }, { ...ctx(), trustedSender: false });
    expect(startNativeDrag).not.toHaveBeenCalled();
    expect(replies).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.any(String),
      expect.objectContaining({
        reason: 'invalid-sender',
      }),
    );
  });

  it('refuses a nested start and releases the lock when the native call returns', () => {
    const startNativeDrag = vi.fn(() => {
      if (startNativeDrag.mock.calls.length === 1) {
        host.startNativeDrag({ ...msg, dragId: 'nested' }, ctx());
      }
    });
    const { host, ctx, replies } = setup({ startNativeDrag });
    const msg = { ...request, paths: [A] };
    host.startNativeDrag(msg, ctx());
    expect(startNativeDrag).toHaveBeenCalledOnce();
    expect(replies).toContainEqual({
      type: 'fs:nativeDragState',
      dragId: 'nested',
      phase: 'refused',
      reason: 'busy',
    });
    host.startNativeDrag({ ...msg, dragId: 'another' }, ctx());
    expect(startNativeDrag).toHaveBeenCalledTimes(2);
  });

  it('starts one native drag with the validated batch and announces it before entry', () => {
    const nativeStart = vi.fn();
    const { host, ctx, replies } = setup({
      startNativeDrag: (_contentsId, paths) => {
        expect(replies).toEqual([
          { type: 'fs:nativeDragState', dragId: 'd1', phase: 'started', paths: [A, B] },
        ]);
        nativeStart(paths);
      },
      validate: () => ({ ok: true, paths: [A, B] }),
    });
    host.startNativeDrag(
      { type: 'fs:startNativeDrag', dragId: 'd1', sessionId: 's1', paths: [B, A] },
      ctx(),
    );
    expect(nativeStart).toHaveBeenCalledExactlyOnceWith([A, B]);
  });

  it('refuses a whole batch if validation rejects one item or the window does not own the session', () => {
    const startNativeDrag = vi.fn();
    const { host, ctx, replies } = setup({
      startNativeDrag,
      validate: () => ({ ok: false, reason: 'symlink-escape', path: B }),
    });
    const msg = {
      type: 'fs:startNativeDrag' as const,
      dragId: 'd1',
      sessionId: 's1',
      paths: [A, B],
    };
    host.startNativeDrag(msg, ctx());
    host.startNativeDrag(msg, ctx(OTHER_CONTENTS));
    host.startNativeDrag(msg, ctx(99));
    expect(startNativeDrag).not.toHaveBeenCalled();
    expect(replies).toEqual([
      { type: 'fs:nativeDragState', dragId: 'd1', phase: 'refused', reason: 'symlink-escape' },
      { type: 'fs:nativeDragState', dragId: 'd1', phase: 'refused', reason: 'unknown-session' },
    ]);
  });
});
