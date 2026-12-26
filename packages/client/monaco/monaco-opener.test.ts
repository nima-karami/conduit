import { expect, it, vi } from 'vitest';
import { onAgentLink } from '../bridge';
import { registerConduitEditorOpener } from './monaco-opener';

const openers = vi.hoisted(() => ({
  link: undefined as undefined | { open(uri: { toString(skip: boolean): string }): boolean },
  disposed: [] as string[],
}));
vi.mock('monaco-editor', () => ({
  editor: {
    registerEditorOpener: () => ({ dispose: () => openers.disposed.push('editor') }),
    registerLinkOpener: (link: typeof openers.link) => {
      openers.link = link;
      return { dispose: () => openers.disposed.push('link') };
    },
  },
}));
vi.mock('../editor/nav-editors', () => ({ groupOfEditor: () => 1 }));
vi.mock('../editor/reveals', () => ({ openDefinitionFile: vi.fn() }));
vi.mock('../project-index', () => ({ pathForUri: vi.fn() }));

it('offers a link in a source file to the shown agent, and leaves every other to Monaco', () => {
  const taken = 'http://localhost:5173/a?b=1';
  const off = onAgentLink((url) => url === taken);
  const registered = registerConduitEditorOpener();
  try {
    const open = (url: string) => openers.link?.open({ toString: () => url });
    expect(open(taken)).toBe(true);
    expect(open('https://example.com/')).toBe(false);
  } finally {
    off();
    registered.dispose();
  }
  expect(openers.disposed).toEqual(['editor', 'link']);
});
