// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { DiffViewer } from './diff-viewer';

const painted = vi.hoisted(() => ({
  sideBySide: undefined as boolean | undefined,
  ruler: undefined as boolean | undefined,
  updates: [] as Painted[],
}));
type Painted = {
  renderSideBySide?: boolean;
  renderOverviewRuler?: boolean;
  fontFamily?: string;
  originalAriaLabel?: string;
  modifiedAriaLabel?: string;
};
const take = (options: Painted) => {
  painted.updates.push(options);
  if (options.renderOverviewRuler !== undefined) painted.ruler = options.renderOverviewRuler;
  if (options.renderSideBySide !== undefined) painted.sideBySide = options.renderSideBySide;
};

vi.mock('monaco-editor', () => ({
  editor: {
    remeasureFonts: () => {},
    createModel: () => ({ getValue: () => '', dispose: () => {} }),
    createDiffEditor: (_host: unknown, options: Painted) => {
      take(options);
      return {
        setModel: () => {},
        getModel: () => null,
        updateOptions: take,
        onDidUpdateDiff: () => ({ dispose: () => {} }),
        getModifiedEditor: () => ({ getScrollTop: () => 0 }),
        dispose: () => {},
      };
    },
  },
}));
vi.mock('../monaco/monaco-languages', () => ({ ensureTokenizer: () => {} }));
vi.mock('../monaco/monaco-theme', () => ({
  codeFontFamily: () => 'monospace',
  ensureTheme: () => 'dark',
}));
vi.mock('../monaco/monaco-overflow-host', () => ({ monacoOverflowHost: () => undefined }));
const update = vi.fn();
vi.mock('../settings/settings', () => ({
  useSettings: () => ({ settings: { diffSideBySide: true }, update }),
}));

let phone = false;
const listeners = new Set<() => void>();
let host: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  window.matchMedia = (query: string) =>
    ({
      get matches() {
        return query.includes('max-width') ? phone : !phone;
      },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }) as unknown as MediaQueryList;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const toggle = () => host.querySelector('[aria-label="Inline view"]');
const resize = (toPhone: boolean) =>
  act(() => {
    phone = toPhone;
    for (const listener of listeners) listener();
  });

it('paints inline on a phone and leaves the saved preference alone', () => {
  phone = true;
  act(() =>
    root.render(<DiffViewer doc={{ path: 'a.ts', head: 'a', work: 'b', binary: false }} />),
  );
  expect(painted.sideBySide).toBe(false);
  expect(painted.ruler).toBe(false);
  expect(toggle()).toBeNull();

  resize(false);
  expect(painted.sideBySide).toBe(true);
  expect(toggle()).not.toBeNull();

  resize(true);
  expect(painted.sideBySide).toBe(false);
  expect(update).not.toHaveBeenCalled();
});

it('names both sides on every update, which Monaco blanks otherwise', async () => {
  painted.updates.length = 0;
  act(() =>
    root.render(<DiffViewer doc={{ path: 'src/a.ts', head: 'a', work: 'b', binary: false }} />),
  );
  await vi.waitFor(() => expect(painted.updates.at(-1)?.fontFamily).toBe('monospace'));
  const [, ...updates] = painted.updates;
  expect(updates.map((o) => [o.originalAriaLabel, o.modifiedAriaLabel])).toEqual(
    updates.map(() => ['Original a.ts', 'Changed a.ts']),
  );
});
