// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createTimer } from '@milkdown/kit/ctx';
import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import { act, createElement, createRef, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { splitPlan } from '../../workspace/plans/plan-blocks';
import { runProseHistory } from '../editor/prose-views';
import { locateDiagram, writeDiagram } from './plan-diagram-write';
import { PlanEditor, type PlanEditorHandle } from './plan-editor';

/**
 * The two block components are stubbed: the real ones reach `monaco-editor` and `@xyflow/react`,
 * neither of which loads in jsdom, and neither is this file's subject — `test/e2e/plan-blocks.
 * e2e.mjs` drives them for real. The switch that picks between them stays real, so the stubs
 * report which one it mounted.
 */
function blockStub(className: string) {
  return async () => {
    const react = await import('react');
    const adapter = await import('@prosemirror-adapter/react');
    return () => {
      const { node } = adapter.useNodeViewContext();
      return react.createElement('div', {
        className,
        'data-lang': String(node.attrs.language ?? ''),
      });
    };
  };
}

vi.mock('./plan-code-block', async () => ({
  PlanDocContext: (await import('react')).createContext({ root: '', slug: '', readOnly: false }),
  PlanCodeBlock: await blockStub('plan__code')(),
}));

vi.mock('./plan-flow-block', async () => ({
  PlanFlowBlock: await blockStub('planflow')(),
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const fixture = readFileSync(
  path.join(__dirname, '../../../test/fixtures/plan-identity.md'),
  'utf8',
);

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  host = null;
});

/**
 * Every Milkdown ctx timer an editor waits on arms a `setTimeout` that is never cleared — not when
 * the timer resolves, not on `editor.destroy()` — and its callback calls the global
 * `removeEventListener`. Fired after jsdom teardown, that is an unhandled ReferenceError, which
 * fails the run although every test passed. Unmounting cannot cancel them, so the environment has
 * to outlive them: every timer started before this hook, so one full timeout from now covers all,
 * and the `setImmediate` lets any that expire in the same tick as ours run first.
 */
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, createTimer('default').timeout));
  await new Promise((resolve) => setImmediate(resolve));
});

/**
 * Milkdown creates its editor in an effect that resolves a promise, so the ProseMirror DOM is not
 * there on the render that mounts it. Drain macrotasks until the root has a child.
 */
async function settle(container: HTMLElement): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    if (container.querySelector('[data-milkdown-root] > *')) return;
  }
}

/** The listener plugin coalesces transactions on its own 200 ms debounce before `updated` fires. */
async function flushListener(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 260));
  });
}

/** The position at the end of top-level child `index`, inside the node. */
function endOfChild(doc: ProseNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += doc.child(i).nodeSize;
  return pos + doc.child(index).nodeSize - 1;
}

interface Mounted {
  container: HTMLDivElement;
  handle: RefObject<PlanEditorHandle | null>;
  /** `fileReadOnly` defaults to `readOnly` — the genuine EACCES case, where the two agree. */
  rerender(body: string, readOnly?: boolean, fileReadOnly?: boolean): Promise<void>;
}

async function mount(
  body: string,
  onBody: (next: string) => void = () => {},
  onBodyRefused: (reason: string) => void = () => {},
): Promise<Mounted> {
  const handle = createRef<PlanEditorHandle>();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const render = async (
    value: string,
    readOnly = false,
    fileReadOnly = readOnly,
  ): Promise<void> => {
    await act(async () => {
      root?.render(
        createElement(PlanEditor, {
          ref: handle,
          body: value,
          readOnly,
          fileReadOnly,
          onBody,
          onBodyRefused,
          onBlockFocus: () => {},
          agentChanged: new Set<string>(),
        }),
      );
    });
  };
  await render(body);
  await settle(host);
  return { container: host, handle, rerender: render };
}

/** ProseMirror writes the document's own editability onto the editor element. */
function editable(container: HTMLElement): string | null {
  return container.querySelector('.ProseMirror')?.getAttribute('contenteditable') ?? null;
}

async function insertAtParagraph(
  handle: RefObject<PlanEditorHandle | null>,
  text: string,
): Promise<void> {
  await act(async () => {
    const view = handle.current?.view();
    if (!view) throw new Error('the editor exposed no ProseMirror view');
    view.dispatch(view.state.tr.insertText(text, endOfChild(view.state.doc, 1)));
  });
  await flushListener();
}

describe('PlanEditor', () => {
  it('Milkdown mounts under React 19 and renders a code_block node view for the fixture', async () => {
    const { container } = await mount(splitPlan(fixture).body);

    expect(container.querySelector('[data-milkdown-root]')).not.toBeNull();
    expect(container.querySelectorAll('[data-lang]')).toHaveLength(2);
  });

  it('the node view switch picks the code block for a ts fence and the diagram for mermaid', async () => {
    const { container } = await mount(splitPlan(fixture).body);
    const langs = [...container.querySelectorAll<HTMLElement>('[data-lang]')].map(
      (el) => el.dataset.lang,
    );

    expect(langs).toEqual(['ts', 'mermaid']);
    expect(container.querySelector('.plan__code')?.getAttribute('data-lang')).toBe('ts');
    expect(container.querySelector('.planflow')?.getAttribute('data-lang')).toBe('mermaid');
  });

  it('editing one paragraph emits a body whose other blocks are byte-identical', async () => {
    const original = splitPlan(fixture).body;
    const bodies: string[] = [];
    const { handle } = await mount(original, (next) => bodies.push(next));

    await insertAtParagraph(handle, ' XYZZY');

    expect(bodies).toHaveLength(1);
    const before = splitPlan(original).blocks;
    const after = splitPlan(bodies[0]).blocks;
    expect(after.map((b) => b.kind)).toEqual(before.map((b) => b.kind));
    expect(after[1].source).toContain('XYZZY');
    for (const i of [0, 2, 3, 4]) {
      expect(after[i].source).toBe(before[i].source);
    }
  });

  it('two transactions inside one debounce window splice against the re-based body', async () => {
    const original = splitPlan(fixture).body;
    const bodies: string[] = [];
    const { handle, rerender } = await mount(original, (next) => bodies.push(next));

    await insertAtParagraph(handle, ' ONE');
    // PlanView writes the first body through; the store hands the same bytes back as the prop.
    await rerender(bodies[0]);
    await insertAtParagraph(handle, 'TWO');

    expect(bodies).toHaveLength(2);
    const before = splitPlan(original).blocks;
    const after = splitPlan(bodies[1]).blocks;
    expect(after[1].source).toContain(' ONETWO');
    for (const i of [0, 2, 3, 4]) {
      expect(after[i].source).toBe(before[i].source);
    }
    expect(handle.current?.getBody()).toBe(bodies[1]);
  });

  it('the first keystroke in an empty plan is written through, not refused', async () => {
    const bodies: string[] = [];
    const refusals: string[] = [];
    const { handle } = await mount(
      '',
      (next) => bodies.push(next),
      (reason) => refusals.push(reason),
    );

    await act(async () => {
      const view = handle.current?.view();
      if (!view) throw new Error('the editor exposed no ProseMirror view');
      view.dispatch(view.state.tr.insertText('Hello', 1));
    });
    await flushListener();

    expect(refusals).toEqual([]);
    expect(bodies).toEqual(['Hello\n']);
  });

  it('readOnly refuses a keystroke, and lifting it restores editing', async () => {
    const bodies: string[] = [];
    const { container, handle, rerender } = await mount(splitPlan(fixture).body, (next) =>
      bodies.push(next),
    );

    expect(editable(container)).toBe('true');

    await rerender(splitPlan(fixture).body, true);
    expect(editable(container)).toBe('false');
    // `editable: false` is ProseMirror's own gate on input, so a typed character never reaches a
    // transaction; a dispatch would bypass exactly the thing under test.
    expect(handle.current?.view()?.editable).toBe(false);

    await rerender(splitPlan(fixture).body, false);
    expect(editable(container)).toBe('true');
    expect(handle.current?.view()?.editable).toBe(true);

    await insertAtParagraph(handle, ' AGAIN');
    expect(bodies).toHaveLength(1);
  });

  it('a write refused for read-only reconciles the view instead of stranding the keystroke', async () => {
    const bodies: string[] = [];
    const { handle, rerender } = await mount(paragraphs, (next) => bodies.push(next));

    await act(async () => {
      handle.current?.view()?.focus();
    });
    expect(handle.current?.view()?.hasFocus()).toBe(true);

    await insertAtParagraph(handle, ' STRANDED');
    expect(bodies.at(-1)).toContain('STRANDED');

    // What PlanView hands over once the host refuses the write with EACCES: readOnly, and the body
    // that is still on disk. The caret is in the document, which is what defers an external reload.
    await rerender(paragraphs, true);

    expect(handle.current?.getBody()).toBe(paragraphs);
    expect(handle.current?.view()?.state.doc.textContent).not.toContain('STRANDED');
  });

  it('a conflict stops input without reclaiming the typed text', async () => {
    const bodies: string[] = [];
    const { handle, rerender } = await mount(paragraphs, (next) => bodies.push(next));

    await act(async () => {
      handle.current?.view()?.focus();
    });

    await insertAtParagraph(handle, ' MINE');
    expect(bodies.at(-1)).toContain('MINE');

    // A conflict makes the editor read-only too, while `disk` — and so `body` — is still the
    // PRE-TYPED bytes. Reconciling to it here would throw the typed text away, and "Keep mine"
    // saves `getBody()`: the human's version has to survive until they choose (plan §Settled).
    await rerender(paragraphs, true, false);

    expect(handle.current?.view()?.editable).toBe(false);
    expect(handle.current?.getBody()).toContain('MINE');
    expect(handle.current?.view()?.state.doc.textContent).toContain('MINE');
  });

  /**
   * The row the two flags reach on their own: `state.readOnly` AND a conflict, true at once. The
   * human types, the write goes out, the agent's write lands and raises the conflict, and only
   * then does that in-flight write come back EACCES — which sets `readOnly` with the conflict
   * still standing. The file is genuinely unwritable, so the reconcile would normally be right; it
   * is not right here, because "Keep mine" composes `getBody()` and the human has not chosen yet.
   * So PlanView passes `fileReadOnly={readOnly && conflict === null}` — false for this row, where
   * before the fix it passed `readOnly` and the reconcile wiped what was typed.
   */
  it('a conflict keeps the typed text even once the file itself turns read-only', async () => {
    const bodies: string[] = [];
    const { handle, rerender } = await mount(paragraphs, (next) => bodies.push(next));

    await act(async () => {
      handle.current?.view()?.focus();
    });

    await insertAtParagraph(handle, ' MINE');
    expect(bodies.at(-1)).toContain('MINE');

    // The agent's write arrives first: store `readOnly` still false, conflict set.
    await rerender(paragraphs, true, false);
    expect(handle.current?.getBody()).toContain('MINE');

    // Then EACCES for the write already in flight: store `readOnly` true, conflict still set.
    await rerender(paragraphs, true, false);

    expect(handle.current?.view()?.editable).toBe(false);
    expect(handle.current?.getBody()).toContain('MINE');
    expect(handle.current?.view()?.state.doc.textContent).toContain('MINE');
  });
});

const heading = '# Heading';
const paragraphs = 'First paragraph text.\n\nSecond paragraph text.';
const nestedList = '- one\n  - one a\n  - one b\n- two';
const table = '| a | b |\n| --- | --- |\n| 1 | 2 |';
const blockquote = '> quoted line\n> second line';
const htmlBlock = '<div>x</div>';
const thematicBreak = '---';
const tsFence = '```ts\nexport const a = 1;\n```';
const mermaidFence = '```mermaid\nflowchart LR\n  a --> b\n```';
const footnote = '[^1]: A footnote body.';
const indentedCode = '    const indented = 1;';
const mathBlock = '$$\nE = mc^2\n$$';
/** A fence the agent opened and has not filled: one block to remark, one EMPTY TEXTBLOCK to PM. */
const emptyFence = '```mermaid\n```';
/** Same shape, and the other node markdown cannot express as an empty paragraph. */
const emptyHeading = '#';

const corpus: [name: string, markdown: string][] = [
  ['fixture', fixture],
  // A plan with nothing in its body yet: ProseMirror holds one empty paragraph for all three.
  ['empty document', ''],
  ['frontmatter only', '---\ntitle: Nothing yet\n---\n'],
  ['whitespace only', '  \n\n\t\n'],
  ['heading', heading],
  ['two paragraphs', paragraphs],
  ['nested list', nestedList],
  ['table', table],
  ['blockquote', blockquote],
  ['html block', htmlBlock],
  ['thematic break', thematicBreak],
  ['ts fence', tsFence],
  ['mermaid fence', mermaidFence],
  ['footnote definition', footnote],
  ['indented code block', indentedCode],
  ['math block', mathBlock],
  ['empty mermaid fence', emptyFence],
  ['empty heading', emptyHeading],
  [
    'combined document',
    [
      heading,
      paragraphs,
      nestedList,
      table,
      blockquote,
      htmlBlock,
      thematicBreak,
      tsFence,
      mermaidFence,
      footnote,
      indentedCode,
      mathBlock,
    ].join('\n\n'),
  ],
];

describe('top-level block count agrees with splitPlan across the corpus', () => {
  for (const [name, markdown] of corpus) {
    it(name, async () => {
      const split = splitPlan(markdown);
      const { handle } = await mount(split.body);

      expect(handle.current?.editorBlockCount()).toBe(split.blocks.length);
    });
  }
});

/**
 * Two lists side by side are a document ProseMirror and `splitPlan` count differently: joined by a
 * blank line they read back as one list. That puts the splice base out of step with the document,
 * so the emit after it is refused.
 */
async function appendTwoLists(handle: RefObject<PlanEditorHandle | null>): Promise<void> {
  await act(async () => {
    const view = handle.current?.view();
    if (!view) throw new Error('the editor exposed no ProseMirror view');
    const { bullet_list: list, list_item: item, paragraph } = view.state.schema.nodes;
    const listOf = (text: string) =>
      list.create(null, item.create(null, paragraph.create(null, view.state.schema.text(text))));
    view.dispatch(
      view.state.tr.insert(view.state.doc.content.size, [listOf('one'), listOf('two')]),
    );
  });
  await flushListener();
}

/** What PlanView's Retry does. */
function retry(handle: RefObject<PlanEditorHandle | null>): boolean {
  return handle.current?.resync() ?? false;
}

describe('Retry after a refused emit', () => {
  it('saves what is in the document, not the base the refusal left behind', async () => {
    const bodies: string[] = [];
    const refusals: string[] = [];
    const { handle } = await mount(
      paragraphs,
      (next) => bodies.push(next),
      (reason) => refusals.push(reason),
    );

    await appendTwoLists(handle);
    expect(refusals).toEqual([]);

    await insertAtParagraph(handle, ' ZZTOP');
    expect(refusals).toHaveLength(1);
    expect(bodies.at(-1) ?? '').not.toContain('ZZTOP');

    expect(retry(handle)).toBe(true);

    expect(bodies.at(-1)).toContain('ZZTOP');
    expect(bodies.at(-1)).toContain('First paragraph text.');
  });

  it('leaves the base consistent, so the next keystroke is not refused again', async () => {
    const bodies: string[] = [];
    const refusals: string[] = [];
    const { handle } = await mount(
      paragraphs,
      (next) => bodies.push(next),
      (reason) => refusals.push(reason),
    );

    await appendTwoLists(handle);
    await insertAtParagraph(handle, ' ZZTOP');
    expect(retry(handle)).toBe(true);

    await insertAtParagraph(handle, ' AGAIN');

    expect(refusals).toHaveLength(1);
    expect(bodies.at(-1)).toContain('ZZTOP AGAIN');
    expect(bodies.at(-1)).toContain('First paragraph text.');
  });

  /**
   * remark-stringify's defaults are not this repo's markdown: Milkdown configures only `handlers`
   * and `encode`, so a whole-document serialisation rewrites `- ` to `* `, `_em_` to `*em*` and
   * `1)` to `1.`. A Retry that serialises therefore rewrites every block the human never touched —
   * and with them every agent-changed hash. Plain paragraphs are serialiser-stable, which is why
   * the three Retry tests above cannot see it.
   */
  const hostile = [
    '# Hostile heading',
    'A plain paragraph to type into.',
    '- one\n  - one a\n  - one b\n- two',
    'Text with _em_ and __strong__ in it.',
    '1) first\n2) second',
  ].join('\n\n');

  it('keeps untouched blocks byte-identical through a Retry on the fast path', async () => {
    const bodies: string[] = [];
    const { handle } = await mount(hostile, (next) => bodies.push(next));

    await insertAtParagraph(handle, ' TYPED');
    expect(retry(handle)).toBe(true);

    const before = splitPlan(hostile).blocks;
    const after = splitPlan(bodies.at(-1) ?? '').blocks;
    expect(after).toHaveLength(before.length);
    expect(after[1].source).toContain('TYPED');
    for (const i of [0, 2, 3, 4]) {
      expect(after[i].source).toBe(before[i].source);
    }
  });

  // The other Retry: the emit succeeded and the host write failed, so the base is already the
  // document. Re-parsing there would drop the caret and remount every fence for nothing.
  it('re-emits without touching the document when the base is already consistent', async () => {
    const bodies: string[] = [];
    const { handle } = await mount(paragraphs, (next) => bodies.push(next));

    await insertAtParagraph(handle, ' ZZTOP');
    const before = handle.current?.view()?.state.doc;

    expect(retry(handle)).toBe(true);

    expect(handle.current?.view()?.state.doc).toBe(before);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain('ZZTOP');
  });
});

describe('fence fidelity through the write path', () => {
  async function editDiagram(handle: RefObject<PlanEditorHandle | null>): Promise<void> {
    await act(async () => {
      const view = handle.current?.view();
      if (!view) throw new Error('the editor exposed no ProseMirror view');
      const basis = locateDiagram(view.state.doc, 'flow-0')?.node.textContent ?? '';
      expect(
        writeDiagram(view, 'flow-0', [{ op: 'relabelEdge', edge: 0, label: 'load' }], basis),
      ).toBe(null);
    });
    await flushListener();
  }

  it('editing a ~~~ fence with info string `mermaid title="x"` keeps its opener/closer', async () => {
    const body = [
      '# Plan',
      '',
      'Intro.',
      '',
      '~~~mermaid title="x"',
      'flowchart LR',
      '  %% kept',
      '  a -- batch --> b',
      '~~~',
      '',
      'After.',
      '',
    ].join('\n');
    const bodies: string[] = [];
    const { handle } = await mount(body, (next) => bodies.push(next));

    await editDiagram(handle);

    expect(bodies).toEqual([body.replace('  a -- batch --> b', '  a -- load --> b')]);
  });

  it('a CRLF plan stays CRLF after one diagram edit (joins and new block)', async () => {
    const body = [
      '# Plan',
      '',
      'Intro.',
      '',
      '```mermaid',
      'flowchart LR',
      '  a -- batch --> b',
      '```',
      '',
      'After.',
      '',
    ].join('\r\n');
    const bodies: string[] = [];
    const { handle } = await mount(body, (next) => bodies.push(next));

    await editDiagram(handle);
    expect(bodies).toEqual([body.replace('  a -- batch --> b', '  a -- load --> b')]);

    await act(async () => {
      const view = handle.current?.view();
      if (!view) throw new Error('the editor exposed no ProseMirror view');
      const para = view.state.schema.nodes.paragraph.create(null, view.state.schema.text('New.'));
      view.dispatch(view.state.tr.insert(view.state.doc.content.size, para));
    });
    await flushListener();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(`${bodies[0].replace(/\r\n$/, '')}\r\n\r\nNew.\r\n`);
  });
});

it('owns empty redo until the plan view is destroyed', async () => {
  const { handle } = await mount('A plan');
  const view = handle.current?.view();
  if (!view) throw new Error('no plan view');
  view.focus();
  const event = new KeyboardEvent('keydown', {
    key: 'Z',
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  view.dom.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(runProseHistory(document.activeElement, 'redo')).toBe(true);
  await act(async () => root?.unmount());
  root = null;
  expect(runProseHistory(view.dom, 'redo')).toBe(false);
});
it('routes diagram commands to the plan without stealing history from nested editors', async () => {
  const { handle } = await mount('A plan');
  const view = handle.current?.view();
  if (!view) throw new Error('no plan view');
  const canvas = document.createElement('div');
  canvas.className = 'planflow__canvas';
  canvas.innerHTML =
    '<button>Fit</button><input><textarea></textarea><div class="monaco-editor" tabindex="0"></div>';
  view.dom.append(canvas);
  for (const child of canvas.querySelectorAll<HTMLElement>('*')) {
    child.focus();
    expect(runProseHistory(document.activeElement, 'redo')).toBe(child.tagName === 'BUTTON');
  }
  canvas.remove();
});

describe('a new paragraph', () => {
  it.each(['', ' '])('typed after "%s" is saved, and is no block while blank', async (blank) => {
    const bodies: string[] = [];
    const refusals: string[] = [];
    const { handle } = await mount(
      '# Title\n\nbody\n',
      (next) => bodies.push(next),
      (reason) => refusals.push(reason),
    );
    const view = handle.current?.view();
    if (!view) throw new Error('the editor exposed no ProseMirror view');
    const at = view.state.doc.child(0).nodeSize;

    await act(async () => {
      view.dispatch(view.state.tr.insert(at, view.state.schema.nodes.paragraph.create()));
    });
    if (blank) {
      await act(async () => {
        view.dispatch(view.state.tr.insertText(blank, at + 1));
      });
    }
    expect(handle.current?.editorBlockCount()).toBe(2);
    await act(async () => {
      view.dispatch(view.state.tr.insertText('new', at + 1 + blank.length));
    });

    expect(refusals).toEqual([]);
    expect(splitPlan(bodies.at(-1) ?? '').blocks.map((b) => b.source.trim())).toEqual([
      '# Title',
      expect.stringContaining('new'),
      'body',
    ]);
    expect(handle.current?.blockDom(2)?.textContent).toBe('body');
  });
});
