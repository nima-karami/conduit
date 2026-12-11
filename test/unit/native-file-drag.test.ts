// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostToWebview, WebviewToHost } from '../../src/protocol';
import {
  installNativeFileDrag,
  matchNativeFileDrop,
  sameNativeDragPaths,
  startNativeFileDrag,
} from '../../webview/native-file-drag';

const bridge = vi.hoisted(() => ({
  post: vi.fn<(msg: WebviewToHost) => void>(),
  handlers: new Set<(msg: HostToWebview) => void>(),
}));
vi.mock('../../webview/bridge', () => ({
  post: bridge.post,
  subscribe: (handler: (msg: HostToWebview) => void) => {
    bridge.handlers.add(handler);
    return () => bridge.handlers.delete(handler);
  },
  pathForDroppedFile: (file: File) => file.name,
}));

const picked = '/root/one.txt';
const folder = '/root/folder';

function transfer(...paths: string[]): DataTransfer {
  return {
    files: paths.map((path) => ({ name: path })),
    types: ['Files'],
  } as unknown as DataTransfer;
}

function emit(message: HostToWebview) {
  for (const handler of bridge.handlers) handler(message);
}

function start(paths: string[] = [picked, folder]) {
  const clear = vi.fn();
  startNativeFileDrag('test-session', paths, picked, clear);
  const request = bridge.post.mock.lastCall?.[0];
  if (request?.type !== 'fs:startNativeDrag') throw new Error('Native drag request missing');
  return { dragId: request.dragId, clear };
}

describe('same native Files drop', () => {
  it('requires every path exactly once and accepts reordered Windows spellings', () => {
    expect(sameNativeDragPaths(['C:/A', 'C:/B'], ['c:\\b', 'C:\\a'], true)).toBe(true);
    expect(sameNativeDragPaths(['C:/A', 'C:/B'], ['c:\\a', 'C:\\a'], true)).toBe(false);
    expect(sameNativeDragPaths([picked, folder], [picked], false)).toBe(false);
    expect(sameNativeDragPaths([picked], ['/root/ONE.txt'], false)).toBe(false);
    expect(sameNativeDragPaths([], [], false)).toBe(false);
  });

  let uninstall: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    uninstall = installNativeFileDrag(window);
  });
  afterEach(() => {
    uninstall();
    vi.useRealTimers();
    bridge.post.mockClear();
  });

  it('uses only host-accepted paths and keeps the match through a Windows return', () => {
    const { dragId, clear } = start();
    const files = transfer(folder, picked);
    expect(matchNativeFileDrop(files)).toBeUndefined();
    emit({ type: 'fs:nativeDragState', dragId, phase: 'started', paths: [picked, folder] });
    expect(matchNativeFileDrop(transfer(picked, '/unrelated/folder'))).toBeUndefined();
    emit({ type: 'fs:nativeDragState', dragId, phase: 'returned' });
    expect(clear).toHaveBeenCalled();
    expect(matchNativeFileDrop(files)?.grabbedPath).toBe(picked);

    const drop = new Event('drop', { bubbles: true });
    Object.defineProperty(drop, 'dataTransfer', { value: files });
    window.dispatchEvent(drop);
    expect(matchNativeFileDrop(files)?.paths).toEqual([picked, folder]);
    vi.runAllTimers();
    expect(matchNativeFileDrop(files)).toBeUndefined();
  });

  it('ignores stale replies, then clears on refusal and the next pointer gesture', () => {
    const old = start();
    const current = start();
    expect(old.clear).toHaveBeenCalledOnce();
    emit({ type: 'fs:nativeDragState', dragId: current.dragId, phase: 'started', paths: [picked] });
    emit({ type: 'fs:nativeDragState', dragId: old.dragId, phase: 'refused', reason: 'failed' });
    expect(matchNativeFileDrop(transfer(picked))).toBeDefined();
    window.dispatchEvent(new Event('pointerdown'));
    expect(matchNativeFileDrop(transfer(picked))).toBeUndefined();
    expect(current.clear).toHaveBeenCalledOnce();

    const refused = start();
    emit({
      type: 'fs:nativeDragState',
      dragId: refused.dragId,
      phase: 'refused',
      reason: 'missing',
    });
    expect(refused.clear).toHaveBeenCalledOnce();
    expect(matchNativeFileDrop(transfer(picked, folder))).toBeUndefined();
  });
});
