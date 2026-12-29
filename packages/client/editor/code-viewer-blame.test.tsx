// @vitest-environment jsdom
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const listeners = new Set<(message: object) => void>();
  const actions = new Map<string, () => void>();
  const widgets: { getDomNode(): HTMLElement }[] = [];
  const nothing = () => ({ dispose() {} });
  // Everything else the viewer calls on these matters only to what Monaco draws.
  const rest = (own: Record<string, unknown>) =>
    new Proxy(own, { get: (target, key: string) => target[key] ?? nothing });
  const model = rest({
    getLineMaxColumn: () => 1,
    getOffsetAt: () => 0,
    getVersionId: () => 1,
    onDidChangeContent: nothing,
  });
  const editor = rest({
    addContentWidget: (widget: (typeof widgets)[number]) => widgets.push(widget),
    addAction: (action: { id: string; run(): void }) => {
      actions.set(action.id, action.run);
      return nothing();
    },
    getPosition: () => ({ lineNumber: 1, column: 1 }),
    getModel: () => model,
  });
  return { listeners, actions, widgets, editor, model };
});

vi.mock('monaco-editor', () => ({
  editor: {
    create: () => fake.editor,
    setTheme() {},
    CursorChangeReason: {},
    EditorOption: {},
    ContentWidgetPositionPreference: {},
  },
  KeyCode: {},
  KeyMod: {},
}));
vi.mock('../bridge', async (original) => ({
  ...(await original<typeof import('../bridge')>()),
  post: () => {},
  subscribe: (cb: (message: object) => void) => {
    fake.listeners.add(cb);
    return () => fake.listeners.delete(cb);
  },
}));
vi.mock('./file-model', () => ({ ensureFileModel: () => fake.model }));
vi.mock('./file-saves', () => ({
  fileSaves: { attach() {}, trigger() {}, save: async () => true },
  useFileSaveStatus: () => null,
}));
vi.mock('../monaco/monaco-commands', () => ({}));
vi.mock('../monaco/monaco-keybinding', () => ({ monacoKeybindingFor: () => null }));
vi.mock('../monaco/monaco-nav-keybindings', () => ({
  MONACO_KEY_TABLES: {},
  registerCodeViewerEditor: () => () => {},
}));
vi.mock('../monaco/monaco-overflow-host', () => ({ monacoOverflowHost: () => undefined }));
vi.mock('../monaco/monaco-theme', () => ({ codeFontFamily: () => '', ensureTheme: () => '' }));
vi.mock('../monaco/monaco-warmup', () => ({
  gotoInflight: { active: () => false, subscribe: () => () => {} },
}));
vi.mock('../monaco/scrollbar', () => ({ SLIM_SCROLLBAR: {} }));
vi.mock('../monaco/use-code-font', () => ({ useCodeFont() {} }));
vi.mock('../language-tools/ts-nav', () => ({ hasCodeNavigation: () => false, runNavCommand() {} }));
vi.mock('../notes/use-note-markers', () => ({ useNoteMarkers() {} }));
vi.mock('../source-control/change-peek', () => ({ ChangePeek: () => null }));
vi.mock('../source-control/use-change-markers', () => ({
  DEGRADED_HINT: '',
  useChangeMarkers: () => ({ markers: [] }),
}));
vi.mock('../use-peek-zone', () => ({ usePeekZone: () => ({}) }));

import { asRead } from '../host/file-reads';
import { SettingsProvider } from '../settings/settings';
import { CodeViewer } from './code-viewer';

const path = '/a.ts';
const blame = () =>
  (asRead({ type: 'git:blame', sessionId: 's', path } as WebviewToHost) as { asked: number }).asked;
const lines = (author: string, asked: number): HostToWebview => ({
  type: 'git:blameResult',
  sessionId: 's',
  path,
  asked,
  lines: [{ line: 1, sha: '', author, authorTime: 0, summary: '', uncommitted: true }],
});

it('keeps the authors of lines when an older answer about them arrives later', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const doc = { path, language: 'typescript', content: '', truncated: false, binary: false };
  await act(async () =>
    root.render(
      createElement(SettingsProvider, null, createElement(CodeViewer, { doc, sessionId: 's' })),
    ),
  );
  const say = (message: HostToWebview) =>
    act(async () => {
      for (const hear of fake.listeners) hear(message);
    });
  await act(async () => fake.actions.get('agentdeck.toggleGitBlame')?.());
  const [older, newer] = [blame(), blame()];
  await say(lines('Newer', newer));
  await say(lines('Older', older));
  expect(fake.widgets[0].getDomNode().textContent).toBe('Newer');
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
