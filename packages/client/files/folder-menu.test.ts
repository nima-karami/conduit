import { describe, expect, it, vi } from 'vitest';
import type { FolderSectionModel } from '../sessions/session-sections';
import { buildFolderMenuItems, type FolderMenuHandlers } from './folder-menu';

const sec = (over: Partial<FolderSectionModel> = {}): FolderSectionModel => ({
  path: '/w/ci-image',
  key: '/w/ci-image',
  kind: 'attached',
  missing: false,
  name: 'ci-image',
  label: 'ci-image',
  ...over,
});

const handlers = (): FolderMenuHandlers & Record<string, ReturnType<typeof vi.fn>> => ({
  makeHome: vi.fn(),
  reveal: vi.fn(),
  copyPath: vi.fn(),
  remove: vi.fn(),
});

describe('buildFolderMenuItems', () => {
  it('home: Reveal in Explorer, Copy path — no Remove, no Make home', () => {
    const items = buildFolderMenuItems(sec({ kind: 'home' }), handlers(), 'win32');
    expect(items.map((i) => i.label)).toEqual(['Reveal in Explorer', 'Copy path']);
  });

  // The add button shows on hover only, so the menu is the way to it that never hides.
  it('offers Add folder when the session may add one, and runs it', () => {
    const addFolder = vi.fn();
    const items = buildFolderMenuItems(sec(), { ...handlers(), addFolder }, 'win32');
    items.find((i) => i.label === 'Add folder…')?.onClick?.();
    expect(addFolder).toHaveBeenCalledOnce();
  });

  it('offers no Make home to who may not change the folders others reach', () => {
    const items = buildFolderMenuItems(sec(), { ...handlers(), makeHome: undefined }, 'win32');
    expect(items.map((i) => i.label)).not.toContain('Make home');
  });

  it('names the file manager per platform', () => {
    const label = (platform: 'darwin' | 'linux') =>
      buildFolderMenuItems(sec({ kind: 'home' }), handlers(), platform)[0].label;
    expect(label('darwin')).toBe('Reveal in Finder');
    expect(label('linux')).toBe('Show in Files');
  });

  it('attached: Make home, Reveal, Copy path, Remove from session (danger, separatorBefore)', () => {
    const items = buildFolderMenuItems(sec(), handlers(), 'win32');
    expect(items.map((i) => i.label)).toEqual([
      'Make home',
      'Reveal in Explorer',
      'Copy path',
      'Remove from session',
    ]);
    const remove = items[3];
    expect(remove.danger).toBe(true);
    expect(remove.separatorBefore).toBe(true);
    expect(items.slice(0, 3).every((i) => !i.danger && !i.separatorBefore)).toBe(true);
    expect(items[0].disabled).toBeFalsy();
  });

  it('missing attached: Make home disabled with title "Folder not found"', () => {
    const items = buildFolderMenuItems(sec({ missing: true }), handlers(), 'win32');
    const make = items.find((i) => i.label === 'Make home');
    expect(make?.disabled).toBe(true);
    expect(make?.title).toBe('Folder not found');
    expect(items.find((i) => i.label === 'Remove from session')?.disabled).toBeFalsy();
  });

  it('each item calls its handler', () => {
    const h = handlers();
    const items = buildFolderMenuItems(sec(), h, 'win32');
    for (const i of items) i.onClick();
    expect(h.makeHome).toHaveBeenCalledTimes(1);
    expect(h.reveal).toHaveBeenCalledTimes(1);
    expect(h.copyPath).toHaveBeenCalledTimes(1);
    expect(h.remove).toHaveBeenCalledTimes(1);
  });
});
