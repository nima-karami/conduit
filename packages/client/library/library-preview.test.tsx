// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LIBRARY_LIMITS, type LibraryCollection } from '../../workspace/contracts/library';
import { LibraryPreview, LibraryTree } from './library-preview';

const { preview, library } = vi.hoisted(() => {
  const preview = vi.fn();
  return { preview, library: { preview } };
});
vi.mock('../bridge', () => ({ getLibraryBridge: () => library }));

const collection: LibraryCollection = {
  id: 'c-12345678',
  name: 'Notes',
  sources: [
    { id: 's-12345678', name: 'Docs', kind: 'folder', path: '/docs', exclude: ['rounds/**'] },
  ],
};

it('shows excluded items, caps the preview and leaves unreadable collections collapsed', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const entries = [
    { rel: '.env', kind: 'doc', excluded: 'never_served' },
    { rel: 'rounds', kind: 'folder' },
    ...Array.from({ length: LIBRARY_LIMITS.browsePage + 5 }, (_, i) => ({
      rel: `file-${i}.md`,
      kind: 'doc',
    })),
  ];
  preview.mockResolvedValueOnce({ ok: true, value: entries });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const render = (readable: boolean) =>
    root.render(
      <table>
        <tbody>
          <LibraryPreview
            revision={1}
            collection={collection}
            onAction={vi.fn()}
            busy={false}
            view={{ role: 'Worker', readable }}
          />
        </tbody>
      </table>,
    );
  try {
    await act(async () => render(false));
    expect(host.textContent).toContain('not readable by Worker');
    expect(preview).not.toHaveBeenCalled();
    await act(async () => render(true));
    expect(preview).toHaveBeenCalledWith(collection.id, collection.sources[0].id, '');
    expect(host.querySelectorAll('tr')).toHaveLength(LIBRARY_LIMITS.browsePage + 3);
    expect(host.textContent).toContain('+7 more');
    expect(host.textContent).toContain('Notes/Docs/file-0.md');
    const excluded = [...host.querySelectorAll('tr[data-excluded="true"]')];
    expect(excluded.map((row) => row.querySelector('code')?.textContent)).toEqual(['—', '—']);
    expect(excluded[0].textContent).toContain('Never shared · secrets');
    expect(excluded[1].textContent).toContain('Excluded · rounds/**');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('renders a single file source as one row without a disclosure button', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  preview.mockResolvedValueOnce({
    ok: true,
    value: [{ rel: '', kind: 'doc', excluded: 'binary' }],
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const file: LibraryCollection = {
    ...collection,
    sources: [{ ...collection.sources[0], kind: 'file', name: 'Map.png', path: '/docs/Map.png' }],
  };
  try {
    await act(async () =>
      root.render(
        <table>
          <tbody>
            <LibraryPreview revision={1} collection={file} onAction={vi.fn()} busy={false} />
          </tbody>
        </table>,
      ),
    );
    expect(host.querySelectorAll('tr')).toHaveLength(1);
    expect(host.querySelector('button.library-tree-label')).toBeNull();
    expect(host.textContent).toContain('Listed, never read · binary');
    expect(host.querySelector('td code')?.textContent).toBe('—');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('moves focus to the next row when a focused treegrid row is removed', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const render = (names: string[]) =>
    root.render(
      <LibraryTree>
        <tbody>
          {names.map((name) => (
            <tr key={name} data-tree-row={name} aria-level={1} tabIndex={-1}>
              <td>{name}</td>
            </tr>
          ))}
        </tbody>
      </LibraryTree>,
    );
  try {
    await act(async () => render(['A', 'B', 'C']));
    const row = (name: string) =>
      host.querySelector<HTMLTableRowElement>(`[data-tree-row="${name}"]`);
    await act(async () => row('B')?.focus());
    await act(async () => render(['A', 'C']));
    expect(document.activeElement).toBe(row('C'));
    expect(row('C')?.tabIndex).toBe(0);
    await act(async () => render(['A']));
    expect(document.activeElement).toBe(row('A'));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
