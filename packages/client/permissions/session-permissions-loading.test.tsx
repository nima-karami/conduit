// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { getOverlays } from '../overlays/overlay-store';
import { type OpenPermissions, SessionPermissions } from './session-permissions';

vi.mock('./session-drawer', () => new Promise(() => {}));

let root: Root;
let editor: HTMLTextAreaElement;
let show: (open: OpenPermissions | null) => void = () => {};
const typed = vi.fn();
function App() {
  const [open, setOpen] = useState<OpenPermissions | null>(null);
  show = setOpen;
  return (
    <SessionPermissions
      open={open}
      sessions={[]}
      policy={undefined}
      mcp={{} as ConduitMcpApi}
      serverConnected
      onClose={() => setOpen(null)}
      onOpenInSettings={() => {}}
      onOpenActivity={() => {}}
      onRelaunch={async () => {}}
    />
  );
}
const press = (key: string) =>
  act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(async () => {
  editor = document.createElement('textarea');
  editor.addEventListener('keydown', typed);
  const host = document.createElement('div');
  document.body.append(host, editor);
  root = createRoot(host);
  await act(async () => root.render(<App />));
  editor.focus();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  typed.mockClear();
});

const free = async () => {
  expect(getOverlays()).toEqual([]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(editor);
  await press('a');
  expect(typed).toHaveBeenCalledOnce();
};

it('leaves the keyboard alone until a drawer is opened', free);

it('gives the keyboard back when a drawer is closed while its code still loads', async () => {
  await act(async () => show({ sessionId: 's1', revision: 1 }));
  expect(getOverlays()).toHaveLength(1);
  await press('b');
  expect(typed).not.toHaveBeenCalled();
  await press('Escape');
  await free();
});

it('gives it back when the session goes while the code still loads', async () => {
  await act(async () => show({ sessionId: 's1', revision: 1 }));
  await act(async () => show(null));
  await free();
});
