// @vitest-environment jsdom
import { act, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { usePrunedFiles } from './content-cache';
import type { OpenDoc } from './editor/docs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tab = (path: string): OpenDoc => ({
  id: `file:${path}`,
  kind: 'file',
  path,
  title: path,
  sessionId: 's',
});

/** A tab and its text. `move` renames both together, as a renamed file does. */
async function openTab(path: string, text: string) {
  const page = {
    shown: '',
    /** Runs once, after the next drawing and before the effects that follow it. */
    onceDrawn: null as (() => void) | null,
    move: (_to: string) => {},
    hear: (_path: string, _text: string) => {},
    kept: [] as string[],
  };
  function Page() {
    const [docs, setDocs] = useState([tab(path)]);
    const [files, setFiles] = useState(new Map<string, string>());
    usePrunedFiles(files, setFiles, docs);
    page.shown = files.get(docs[0].path) ?? 'Loading';
    page.kept = [...files.keys()];
    page.hear = (at, content) => setFiles((now) => new Map(now).set(at, content));
    page.move = (to) => {
      setDocs([tab(to)]);
      setFiles((now) => {
        const next = new Map(now);
        const content = next.get(docs[0].path);
        next.delete(docs[0].path);
        if (content !== undefined) next.set(to, content);
        return next;
      });
    };
    useLayoutEffect(() => {
      const run = page.onceDrawn;
      page.onceDrawn = null;
      run?.();
    });
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Page />));
  await act(async () => page.hear(path, text));
  return page;
}

it('keeps the text of a tab whose rename is undone just as the rename is drawn', async () => {
  const page = await openTab('/u.ts', 'unsaved');
  page.onceDrawn = () => page.move('/u.ts');
  await act(async () => page.move('/u2.ts'));
  expect(page.shown).toBe('unsaved');
  expect(page.kept).toEqual(['/u.ts']);
});

it('lets go of what came for a tab that is closed', async () => {
  const page = await openTab('/a.ts', 'a');
  await act(async () => page.hear('/closed.ts', 'late'));
  expect(page.kept).toEqual(['/a.ts']);
});
