// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ReleaseNotesPage } from './release-notes-page';

const { openExternal, readChangelog } = vi.hoisted(() => ({
  openExternal: vi.fn(),
  readChangelog: vi.fn<() => Promise<string | null>>(),
}));
vi.mock('../bridge', () => ({
  openExternal,
  readChangelog,
  post: vi.fn(),
}));

const CHANGELOG = [
  '# Changelog',
  '## [Unreleased]',
  '- Upcoming',
  '## [0.3.0] — 2026-11-04',
  '### Added',
  '- Third',
  '## [0.2.0] — 2026-10-01 [YANKED]',
  '- Second',
  '## [0.1.0] — 2025-12-31',
  '- First `code` and [link](https://example.com/x)',
].join('\n');

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

async function render() {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<ReleaseNotesPage />));
}
const versions = () => [...document.querySelectorAll('[data-release-version] h2')];

describe('ReleaseNotesPage', () => {
  it('renders all released versions and their notes in newest-first order', async () => {
    readChangelog.mockResolvedValue(CHANGELOG);
    await render();
    expect(versions().map((heading) => heading.textContent)).toEqual(['0.3.0', '0.2.0', '0.1.0']);
    const notes = document.querySelector('[data-release-notes="ready"]');
    expect([...notes!.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
      'Third',
      'Second',
      'First code and link',
    ]);
    expect(notes?.querySelector('code')?.textContent).toBe('code');
    expect(notes?.querySelectorAll('a')).toHaveLength(1);
    act(() => notes?.querySelector<HTMLAnchorElement>('a')?.click());
    expect(openExternal).toHaveBeenCalledWith('https://example.com/x');
  });

  it('offers Retry when the read fails, and recovers', async () => {
    readChangelog.mockRejectedValueOnce(new Error('EACCES')).mockResolvedValue(CHANGELOG);
    await render();
    expect(document.querySelector('[data-release-notes="failed"]')?.textContent).toContain(
      'Couldn’t load the release notes.',
    );
    await act(async () => document.querySelector<HTMLElement>('.relnotes__status button')?.click());
    expect(versions()[0]?.textContent).toBe('0.3.0');
  });

  it('says so when the build has no changelog', async () => {
    readChangelog.mockResolvedValue(null);
    await render();
    expect(document.querySelector('[data-release-notes="empty"]')?.textContent).toBe(
      'This build has no release notes.',
    );
  });
});
