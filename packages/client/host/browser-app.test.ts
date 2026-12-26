// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

const { drawWith } = vi.hoisted(() => ({ drawWith: vi.fn<(load: () => Promise<void>) => void>() }));
vi.mock('../on-demand-view', () => ({ drawWith }));
vi.mock('../app', () => ({ App: null }));
vi.mock('../bridge', () => ({ initialSettings: {} }));
vi.mock('../settings/settings', () => ({ SettingsProvider: null }));
vi.mock('./too-many-tabs', () => ({ TooManyTabs: null, tooManyTabs: null }));
vi.mock('../terminal/terminal-fonts', () => ({ loadBootFonts: async () => {} }));

let link: { disabled: boolean; onload?: () => void; onerror?: () => void };
let styles: () => Promise<void>;
beforeEach(async () => {
  vi.resetModules();
  link = { disabled: true };
  vi.spyOn(document, 'querySelector').mockImplementation(() => link as never);
  await (await import('./browser-app')).prepareBrowser();
  [[styles]] = drawWith.mock.calls.slice(-1);
});
const settled = async (work: Promise<void>) => {
  let state = 'waiting';
  work.then(
    () => (state = 'here'),
    () => (state = 'failed'),
  );
  await new Promise((done) => setTimeout(done));
  return state;
};

it('every view waits for the same styles', async () => {
  const first = styles();
  const second = styles();
  expect(await settled(first)).toBe('waiting');
  expect(await settled(second)).toBe('waiting');
  link.onload?.();
  expect(await settled(first)).toBe('here');
  expect(await settled(second)).toBe('here');
  expect(await settled(styles())).toBe('here');
});

it('asks for the styles again after a failure', async () => {
  const first = styles();
  const second = styles();
  link.onerror?.();
  expect(await settled(first)).toBe('failed');
  expect(await settled(second)).toBe('failed');
  expect(link.disabled).toBe(true);
  const again = styles();
  expect(link.disabled).toBe(false);
  link.onload?.();
  expect(await settled(again)).toBe('here');
});
