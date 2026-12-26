/**
 * A navigation is never silent, even when the machinery under it fails — spec contract 3,
 * docs/specs/archive/2026-08-21-goto-definition-flows.md.
 *
 * `runNavCommand`'s callers all `void` its promise, so an escaping rejection reaches nobody.
 * The reachable ones are real: monaco's TS mode rejects with a bare STRING ("TypeScript not
 * registered!") until it is set up — which is precisely the window flow row 39 fires in — and
 * an editor whose tab closes mid-flight throws from the message path instead.
 *
 * Only the three modules that reach into monaco's own internals are stubbed. `ts-project`,
 * `project-index`, `toast-store` and `monaco-message` run for real, so what these cases assert
 * is the message the user would actually get.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setDefinitionOpener } from '../editor/reveals';
import { runNavCommand } from '../language-tools/ts-nav';
import { __resetToastsForTest, getToastsSnapshot, subscribeToasts } from '../overlays/toast-store';
import { ConduitTypeScriptWorker } from '../ts.worker';
import { showNavMessage } from './monaco-message';
import { gotoInflight } from './monaco-warmup';

// vi.mock factories are hoisted above the imports, so the state they close over has to be
// hoisted with them. extraLibs stands in for the worker's extraLib map, which is where a
// navigation target's content lives when no tab is open on it.
const { getTypeScriptWorker, extraLibs, optionsChanged } = vi.hoisted(() => ({
  optionsChanged: new Set<() => void>(),
  getTypeScriptWorker: vi.fn(),
  extraLibs: {} as Record<string, { content: string; version: number }>,
}));

// `ts.worker` is a worker entry: it assigns `self.onmessage` as it loads.
vi.hoisted(() => {
  (globalThis as { self?: unknown }).self ??= globalThis;
});

vi.mock('monaco-editor', () => ({
  Uri: { parse: (s: string) => ({ toString: () => s, path: s }) },
  Range: { lift: (r: unknown) => ({ ...(r as object), containsPosition: () => false }) },
  editor: {
    getModel: () => null,
    createModel: (content: string, _lang: string, uri: unknown) => ({
      uri,
      getValue: () => content,
      getPositionAt: () => ({ lineNumber: 1, column: 1 }),
    }),
  },
  languages: {},
  typescript: {
    getTypeScriptWorker: () => getTypeScriptWorker(),
    getJavaScriptWorker: () => getTypeScriptWorker(),
    typescriptDefaults: {
      getExtraLibs: () => extraLibs,
      onDidChange: (cb: () => void) => {
        optionsChanged.add(cb);
        return { dispose: () => optionsChanged.delete(cb) };
      },
    },
  },
}));
// 40+ real basic-language grammars, none of which a failure case reaches.
vi.mock('./monaco-languages', () => ({ ensureTokenizer: () => {} }));
vi.mock('./monaco-commands', () => ({ executeCommandWithArgs: vi.fn() }));

/** Enough editor for the failure paths: a TS model, a cursor, no contributions. */
function fakeEditor(over: Record<string, unknown> = {}) {
  const model = {
    uri: { toString: () => 'file:///g%3A/p/a.ts', path: '/g:/p/a.ts' },
    getLanguageId: () => 'typescript',
    getOffsetAt: () => 0,
    getPositionAt: () => ({ lineNumber: 1, column: 1 }),
    getWordAtPosition: () => ({ word: 'foo', startColumn: 1, endColumn: 4 }),
    getVersionId: () => 1,
    isDisposed: () => false,
  };
  return {
    focus: () => {},
    getModel: () => model,
    getPosition: () => ({ lineNumber: 1, column: 1 }),
    getContribution: () => undefined,
    setPosition: () => {},
    revealRangeInCenter: () => {},
    ...over,
  } as never;
}

describe('runNavCommand never throws and never goes quiet', () => {
  beforeEach(() => {
    __resetToastsForTest();
    getTypeScriptWorker.mockReset();
  });

  it('a worker that rejects with a bare string reports instead of escaping', async () => {
    getTypeScriptWorker.mockRejectedValue('TypeScript not registered!');
    const outcome = await runNavCommand(fakeEditor(), 'editor.action.revealDefinition');
    expect(outcome).toEqual({ kind: 'timed-out' });
    expect(getToastsSnapshot().map((t) => t.message)).toEqual([
      'Couldn’t resolve in time. Try again.',
    ]);
  });

  it('a worker that rejects with an Error reports too', async () => {
    getTypeScriptWorker.mockRejectedValue(new Error('worker gone'));
    await expect(runNavCommand(fakeEditor(), 'editor.action.goToReferences')).resolves.toEqual({
      kind: 'timed-out',
    });
  });

  it('leaves the in-flight indicator balanced after a failure', async () => {
    getTypeScriptWorker.mockRejectedValue('TypeScript not registered!');
    await runNavCommand(fakeEditor(), 'editor.action.revealDefinition');
    expect(gotoInflight.active()).toBe(false);
  });

  it('reports even when the editor itself is falling apart', async () => {
    getTypeScriptWorker.mockRejectedValue('TypeScript not registered!');
    const dying = fakeEditor({
      getContribution: () => {
        throw new Error('disposed');
      },
    });
    await expect(runNavCommand(dying, 'editor.action.revealDefinition')).resolves.toEqual({
      kind: 'timed-out',
    });
    expect(getToastsSnapshot()).toHaveLength(1);
  });

  // Monaco disposes its worker when the compiler options change; what waited for it never settles.
  it.each([
    ['handing over the worker', () => new Promise(() => {})],
    ['answering', async () => async () => ({ navigate: () => new Promise(() => {}) })],
  ])('asks the new worker when the old one is replaced while %s', async (_when, old) => {
    const navigate = vi.fn(async () => ({ entries: [], diagnostics: [] }));
    getTypeScriptWorker.mockImplementationOnce(old).mockResolvedValue(async () => ({ navigate }));
    const running = runNavCommand(fakeEditor(), 'editor.action.revealDefinition');
    await vi.waitFor(() => expect(getTypeScriptWorker).toHaveBeenCalledTimes(1));
    for (const changed of [...optionsChanged]) changed();
    await expect(running).resolves.not.toEqual({ kind: 'timed-out' });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(optionsChanged.size).toBe(0);
  });

  it('gives up on a worker that never arrives', async () => {
    vi.useFakeTimers();
    try {
      getTypeScriptWorker.mockReturnValue(new Promise(() => {}));
      const running = runNavCommand(fakeEditor(), 'editor.action.revealDefinition');
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(running).resolves.toEqual({ kind: 'timed-out' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('an unclassifiable command id is a no-op, not a crash', async () => {
    await expect(runNavCommand(fakeEditor(), 'editor.action.formatDocument')).resolves.toEqual({
      kind: 'none',
    });
    expect(gotoInflight.active()).toBe(false);
  });
});

describe('showNavMessage always delivers the text', () => {
  beforeEach(() => __resetToastsForTest());

  it('falls back to the toast when the inline contribution throws', () => {
    const editor = fakeEditor({
      getContribution: () => {
        throw new Error('disposed');
      },
    });
    showNavMessage(editor, {
      text: 'No definition for ‘foo’ here',
      channel: 'inline',
      variant: 'info',
    });
    expect(getToastsSnapshot().map((t) => t.message)).toEqual(['No definition for ‘foo’ here']);
  });

  it('falls back to the toast when there is no contribution at all', () => {
    showNavMessage(fakeEditor(), {
      text: 'Nothing to navigate to here',
      channel: 'inline',
      variant: 'info',
    });
    expect(getToastsSnapshot()).toHaveLength(1);
  });

  it('uses the inline widget when one is available', () => {
    const shown: string[] = [];
    const editor = fakeEditor({
      getContribution: () => ({ showMessage: (m: string) => shown.push(m) }),
    });
    showNavMessage(editor, { text: 'inline please', channel: 'inline', variant: 'info' });
    expect(shown).toEqual(['inline please']);
    expect(getToastsSnapshot()).toHaveLength(0);
  });

  it('subscribers see the fallback toast', () => {
    const seen: number[] = [];
    const off = subscribeToasts(() => seen.push(getToastsSnapshot().length));
    showNavMessage(fakeEditor(), { text: 'x', channel: 'toast', variant: 'error' });
    off();
    expect(seen).toEqual([1]);
  });
});

describe('a diagnostics probe that hangs never degrades into a navigation (review 1)', () => {
  // A DIFFERENT file from the one on screen — a lone alias can live in a barrel, and that is
  // also the case that exercises the cross-file opener rather than an in-place cursor move.
  const TARGET = 'file:///g%3A/p/barrel.ts';
  const SOURCE = `import { z } from 'zod';\nexport const use = z;\n`;
  /** One result, and it is the import ALIAS — the shape that used to jump the caret onto the
   *  import clause of a package that was never indexed. */
  const aliasEntry = {
    fileName: TARGET,
    kind: 'alias',
    textSpan: { start: SOURCE.indexOf('z }'), length: 1 },
  };
  let opened: string[];

  beforeEach(() => {
    __resetToastsForTest();
    getTypeScriptWorker.mockReset();
    extraLibs[TARGET] = { content: SOURCE, version: 1 };
    opened = [];
    setDefinitionOpener((p) => opened.push(p));
  });

  const workerWith = (navigate: () => Promise<unknown>) => {
    getTypeScriptWorker.mockResolvedValue(() => Promise.resolve({ navigate }));
  };
  const answering = (diagnostics: unknown) => async () => ({ entries: [aliasEntry], diagnostics });

  // The cap is the navigation's own 6 s. The type-check once had 1.5 s to itself, which reported a
  // slow check as a failure although its answer was on the way.
  it('reports instead of navigating when the worker never answers', async () => {
    vi.useFakeTimers();
    try {
      workerWith(() => new Promise(() => {}));
      const outcome = runNavCommand(fakeEditor(), 'editor.action.revealDefinition');
      await vi.advanceTimersByTimeAsync(5999);
      expect(getToastsSnapshot()).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      await expect(outcome).resolves.toEqual({ kind: 'timed-out' });
      expect(opened).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a type-check that answers "nothing unresolved" still navigates', async () => {
    workerWith(answering([]));
    const outcome = await runNavCommand(fakeEditor(), 'editor.action.revealDefinition');
    expect(outcome).toEqual({ kind: 'navigated' });
    expect(opened).toHaveLength(1);
  });

  it('a type-check that names the unresolved module reports it, and holds the caret', async () => {
    workerWith(
      answering([
        {
          code: 2307,
          start: SOURCE.indexOf("'zod'"),
          length: 5,
          messageText: 'Cannot find module',
        },
      ]),
    );
    const outcome = await runNavCommand(fakeEditor(), 'editor.action.revealDefinition');
    expect(outcome).toEqual({ kind: 'resolving', specifier: 'zod', fromFile: TARGET });
    expect(opened).toEqual([]);
    // WHICH sentence is `navOutcomeMessage`'s call and is covered in nav-outcome.test.ts —
    // no project has been indexed in this test, so it is the warming-up one. What matters
    // here is that the caret stayed put and the user was told something.
    expect(getToastsSnapshot()).toHaveLength(1);
    expect(getToastsSnapshot()[0].message).not.toMatch(/no definition/i);
  });
});

describe('an index push that lands during the lookup', () => {
  const FILE = 'file:///g%3A/p/a.ts';
  const SOURCE = "import { gone } from 'no-such-package';\nexport const use = gone;\n";
  /** Past the 1.5 s the type-check once had to itself; the real re-check took 2-4 s. */
  const RECHECK_MS = 2000;

  it('does not hold up the verdict on an unresolved import', async () => {
    __resetToastsForTest();
    extraLibs[FILE] = { content: SOURCE, version: 1 };
    const real = new ConduitTypeScriptWorker(
      { getMirrorModels: () => [] },
      { compilerOptions: { noLib: true }, extraLibs },
    );
    // A worker thread: one message at a time, in the order they were posted.
    let queue: Promise<unknown> = Promise.resolve();
    let pushed = false;
    const post = <T>(job: () => Promise<T>): Promise<T> => {
      const reply = queue.then(job);
      queue = reply.catch(() => {});
      return reply;
    };
    const proxy = new Proxy(real, {
      get: (target, method) => {
        // Awaited, so it must not look like a promise.
        if (method === 'then') return undefined;
        const fn = Reflect.get(target, method) as (...args: unknown[]) => Promise<unknown>;
        return (...args: unknown[]) => {
          const reply = post(() => fn.apply(target, args));
          if (!pushed) {
            pushed = true;
            // What Monaco does on every push: re-check the open files.
            void post(() => new Promise((done) => setTimeout(done, RECHECK_MS)));
          }
          return reply;
        };
      },
    });
    getTypeScriptWorker.mockResolvedValue(() => Promise.resolve(proxy));
    const model = {
      uri: { toString: () => FILE, path: '/g:/p/a.ts' },
      getLanguageId: () => 'typescript',
      getOffsetAt: () => SOURCE.lastIndexOf('gone'),
      getWordAtPosition: () => ({ word: 'gone', startColumn: 1, endColumn: 5 }),
      getVersionId: () => 1,
      isDisposed: () => false,
    };
    const outcome = await runNavCommand(
      fakeEditor({ getModel: () => model }),
      'editor.action.revealDefinition',
    );
    expect(pushed).toBe(true);
    expect(outcome).toEqual({ kind: 'resolving', specifier: 'no-such-package', fromFile: FILE });
  });
});
