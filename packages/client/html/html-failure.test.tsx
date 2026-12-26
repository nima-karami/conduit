// @vitest-environment jsdom
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HtmlViewer } from './html-viewer';

const bridge = vi.hoisted(() => ({
  listeners: new Set<(msg: unknown, machine: unknown) => void>(),
  asked: [] as string[],
}));
vi.mock('../bridge', async (original) => ({
  ...(await original<typeof import('../bridge')>()),
  subscribe: (listener: (msg: unknown, machine: unknown) => void) => {
    bridge.listeners.add(listener);
    return () => bridge.listeners.delete(listener);
  },
  post: (msg: { type: string; requestId: string }) => {
    if (msg.type === 'html:canPreview') bridge.asked.push(msg.requestId);
  },
}));
vi.mock('../editor/code-viewer', () => ({ CodeViewer: () => null }));

it('says a preview from another machine didn’t load, and Retry asks again', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const path = qualify('00000000-0000-4000-8000-000000000010', '/work/a.html');
  const doc = { path, content: '<p>a</p>', language: 'html' };
  act(() =>
    root.render(
      <HtmlViewer
        doc={doc as never}
        docId="file:a"
        fallbackView="preview"
        dirty={false}
        onOpenExternally={() => {}}
        onSave={() => undefined}
      />,
    ),
  );
  act(() => {
    for (const listen of [...bridge.listeners])
      listen(
        { type: 'html:canPreviewResult', requestId: bridge.asked.at(-1), result: { ok: false } },
        split(path).machine,
      );
  });
  expect(host.textContent).toContain('This page didn’t load.');
  const retry = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry');
  act(() => retry?.click());
  expect(bridge.asked).toHaveLength(2);
  act(() => root.unmount());
});
