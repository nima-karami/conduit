// @vitest-environment jsdom
import '../../components/loading-dom.testing';
import { webcrypto } from 'node:crypto';
import type { LibraryChange } from '@conduit/protocol/network/library';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { reviewDigest } from './approval';
import { Browse } from './browse';
import { LibraryContext, type Model, useLoad } from './common';
import { client } from './data';
import { Erase } from './history';
import { Diff, Review } from './review';

const path = 'shop/AGENTS.md',
  me = crypto.randomUUID(),
  network = crypto.randomUUID();
const file = { kind: 'put' as const, path, previous: 'a'.repeat(64), content: { text: 'new' } };
const change: LibraryChange = {
  id: crypto.randomUUID(),
  digest: '',
  author: { kind: 'person', id: me },
  base: 3,
  at: 1,
  reason: 'edit',
  files: [file],
  state: 'pending',
};
const library = vi.fn();
const openBrowser = vi.fn();
const api = client({ call: vi.fn(), library }, network, undefined, undefined, openBrowser);
const model: Model = {
  api,
  dir: {
    revision: 1,
    me,
    networks: [],
    sessions: [],
    spaces: [],
    people: [],
    connections: [],
    machines: [],
  },
  owner: true,
  canApprove: true,
  canEdit: true,
  canShare: true,
  machines: [],
  entries: [{ path, oid: file.previous, size: 3, kind: 'doc' }],
  head: null,
  collections: [],
  roles: [],
  sort: 'default',
  filter: [],
  query: '',
  busy: false,
  error: '',
  dismiss: vi.fn(),
  dialogs: vi.fn(),
  left: { current: undefined },
  refresh: vi.fn(),
  run: (job) => {
    void job(() => true);
    return () => {};
  },
  version: '1',
};
function view() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', webcrypto);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  clean = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return async (children: ReactNode, m = model) => {
    await act(async () =>
      root.render(<LibraryContext.Provider value={m}>{children}</LibraryContext.Provider>),
    );
    return host;
  };
}
let clean = async () => {};
afterEach(async () => {
  await clean();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it('shows and counts invisible controls, tags and format marks in review', async () => {
  const host = await view()(
    <Diff pair={{ path, before: '', after: 'a\u202e\u200b\u{e0061}\u0001' }} />,
  );
  for (const code of ['U+202E', 'U+200B', 'U+E0061', 'U+0001'])
    expect(host.textContent).toContain(code);
  expect(host.textContent).toContain('4 hidden characters');
});
it('writes out hidden characters in the paths of a diff', async () => {
  const pair = { path: 'b\u202e.md', from: 'a\u200b.md', before: '', after: 'x\n' };
  const host = await view()(<Diff pair={pair} />);
  expect(host.textContent).toContain('a⟦U+200B⟧.md → b⟦U+202E⟧.md');
  expect(host.textContent).not.toMatch(/[\u202e\u200b]/);
});
it('preserves changes to endings and the last newline alongside other edits', async () => {
  const host = await view()(<Diff pair={{ path, before: 'a\r\nb\nend\n', after: 'a\nB\nend' }} />);
  expect(host.textContent).toContain('U+000D');
  expect(host.textContent).toContain('No final newline');
});
const lines = (host: HTMLElement) =>
  [...host.querySelectorAll('.lib-diff [data-kind]')].map((line) => line.textContent);
it('plain lines are plain, and say nothing of hidden characters', async () => {
  const render = view();
  const host = await render(<Diff pair={{ path, before: 'a\nb\n', after: 'a\nB\n' }} />);
  expect(lines(host)).toEqual(['  a', '- b', '+ B']);
  expect(host.textContent).not.toContain('hidden');
  await render(<Diff pair={{ path, before: '', after: 'a\r\nb\r\n' }} />);
  expect(lines(host)).toEqual(['+ a', '+ b']);
});
it('line endings are written out where they changed, and only there', async () => {
  const render = view();
  const host = await render(
    <Diff pair={{ path, before: 'a\r\nsame\r\n', after: 'a\nsame\r\n' }} />,
  );
  expect(lines(host)).toEqual(['- a⟦U+000D⟧⟦U+000A⟧', '+ a⟦U+000A⟧', '  same']);
  await render(<Diff pair={{ path, before: 'a\r\nb\n', after: 'a\nb\r\n' }} />);
  expect(lines(host)).toEqual([
    '- a⟦U+000D⟧⟦U+000A⟧',
    '- b⟦U+000A⟧',
    '+ a⟦U+000A⟧',
    '+ b⟦U+000D⟧⟦U+000A⟧',
  ]);
  await render(<Diff pair={{ path, before: 'a\nb\n', after: 'a\nnew\r\nb\n' }} />);
  expect(lines(host)).toEqual(['  a', '+ new⟦U+000D⟧⟦U+000A⟧', '  b']);
});
it('an ending typed as text stays on its line', async () => {
  const host = await view()(<Diff pair={{ path, before: '', after: 'a⟦U+000A⟧\n' }} />);
  expect(lines(host)).toEqual(['+ a⟦U+27E6⟧U+000A⟦U+27E7⟧']);
});
it('decodes older base64 text and renders the full path, deletion and exact version being approved', async () => {
  const render = view();
  const shown = {
    ...change,
    files: [
      { ...file, content: { base64: btoa('read me') } },
      { kind: 'delete' as const, path: 'old', previous: file.previous },
    ],
  };
  shown.digest = await reviewDigest(shown);
  library.mockImplementation(async (_, route) => ({
    ok: true,
    value: route === 'GET changes/:id' ? shown : { text: 'previous' },
  }));
  const host = await render(<Review change={shown} open={vi.fn()} done={vi.fn()} back={vi.fn()} />);
  expect(library).toHaveBeenCalledWith(network, 'GET versions/:n/file', {
    params: { n: '3' },
    query: { path: 'old' },
  });
  for (const text of ['previous', 'read me', path, 'Delete', 'old'])
    expect(host.textContent).toContain(text);
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Approve')?.click(),
  );
  await vi.waitFor(() =>
    expect(openBrowser).toHaveBeenCalledWith({
      network,
      id: shown.id,
      action: 'approve',
      digest: shown.digest,
    }),
  );
  await expect(api.approveShown({ ...shown, digest: 'wrong' })).rejects.toThrow();
  expect(openBrowser).toHaveBeenCalledOnce();
});
it('retains last good data after a refresh failure only within the same scope', async () => {
  const render = view();
  const load = vi
    .fn<() => Promise<string>>()
    .mockResolvedValueOnce('saved')
    .mockRejectedValue(Error('Offline'));
  function Page({ scope, version }: { scope: string; version: string }) {
    const { data, error } = useLoad(scope, load, version);
    return (
      <div>
        {data} {error}
      </div>
    );
  }
  await render(<Page scope="one" version="1" />);
  expect((await render(<Page scope="one" version="2" />)).textContent).toContain('saved Offline');
  expect((await render(<Page scope="two" version="2" />)).textContent).not.toContain('saved');
});
it('keeps an open draft tied to its original file when the remote object changes', async () => {
  const render = view();
  library
    .mockResolvedValueOnce({ ok: true, value: { text: 'original' } })
    .mockResolvedValueOnce({ ok: true, value: { text: 'replacement' } });
  const page = (
    <Browse
      choice={{ path: '' }}
      choose={vi.fn()}
      open={vi.fn()}
      erase={vi.fn()}
      folder={vi.fn()}
    />
  );
  const host = await render(page);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit"]')?.click());
  const draft = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Content"]');
  expect(draft()?.value).toBe('original');
  await act(async () => {
    const node = draft();
    if (node) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        node,
        'draft',
      );
      node.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await render(page, { ...model, entries: [{ ...model.entries[0], oid: 'b'.repeat(64) }] });
  expect(draft()?.value).toBe('draft');
});

it('labels deletion, clearing and renaming separately even when the resulting diff is empty', async () => {
  library.mockResolvedValue({ ok: true, value: { text: '' } });
  const pairs = await api.diff({
    ...change,
    files: [
      { ...file, content: { text: '' } },
      { kind: 'delete', path: 'deleted', previous: file.previous },
      { kind: 'rename', from: 'a', to: 'b', previous: file.previous },
    ],
  });
  const host = await view()(pairs.map((pair) => <Diff key={pair.path} pair={pair} />));
  expect(host.textContent).toContain('Edit shop/AGENTS.md');
  expect(host.textContent).toContain('Delete deleted');
  expect(host.textContent).toContain('Rename a → b');
});

it('limits erasure to owners and leaves matching copies unchecked', async () => {
  const render = view();
  const eraseOptions = vi.fn(async () => ({
    paths: [path],
    recommended: [path],
    sameContent: ['copy'],
    options: {},
  }));
  const page = <Erase path={path} close={vi.fn()} done={vi.fn()} />;
  const ctx = { ...model, api: { ...api, eraseOptions } };
  await render(page, { ...ctx, owner: false });
  expect(eraseOptions).not.toHaveBeenCalled();
  expect(document.querySelector('[type=checkbox]')).toBeNull();
  await render(page, ctx);
  const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('[type=checkbox]'));
  expect(inputs.map((x) => x.checked)).toEqual([true, false]);
  await act(async () => inputs[1].click());
  expect(inputs[1].checked).toBe(true);
});
it.each(['Rename', 'Move', 'Delete'])(
  'proposes %s from the file menu without changing the live version',
  async (action) => {
    library.mockResolvedValue({ ok: true, value: { text: 'original' } });
    const submit = vi.fn(
      async (base: number, files: LibraryChange['files'], reason: string, id: string) => ({
        ...change,
        base,
        files,
        reason,
        id,
      }),
    );
    const open = vi.fn();
    const host = await view()(
      <Browse
        choice={{ path: '' }}
        choose={vi.fn()}
        open={open}
        erase={vi.fn()}
        folder={vi.fn()}
      />,
      {
        ...model,
        api: { ...api, submit },
      },
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="File details"]')?.click(),
    );
    const click = async (label: string) =>
      act(async () =>
        Array.from(document.querySelectorAll('button'))
          .find((b) => b.textContent === label)
          ?.click(),
      );
    await click(action);
    expect(submit).not.toHaveBeenCalled();
    if (action !== 'Delete') {
      const node = document.querySelector<HTMLInputElement>('[aria-label="Destination"]');
      if (!node) throw Error('Missing destination');
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          node,
          action === 'Move' ? 'next' : 'new.md',
        );
        node.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await click('Propose');
    expect(submit).toHaveBeenCalledWith(
      0,
      [
        action === 'Delete'
          ? { kind: 'delete', path, previous: file.previous }
          : {
              kind: 'rename',
              from: path,
              to: action === 'Move' ? 'next/AGENTS.md' : 'shop/new.md',
              previous: file.previous,
            },
      ],
      expect.any(String),
      expect.any(String),
    );
    expect(open).toHaveBeenCalledWith(await submit.mock.results[0].value);
  },
);
