import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileContentDTO } from '../../src/protocol';
import { fileSaves } from '../../webview/file-saves';
import { type BufferModel, openMarkdownBuffer } from '../../webview/markdown-buffer';

const { getModel } = vi.hoisted(() => ({ getModel: vi.fn() }));

vi.mock('monaco-editor', async () => {
  const { URI } = await import('monaco-editor/esm/vs/base/common/uri.js');
  return { Uri: URI, editor: { getModel, EndOfLinePreference: { TextDefined: 0 } } };
});
vi.mock('../../webview/monaco-languages', () => ({ ensureTokenizer: vi.fn() }));

const path = '/project/notes.md';
const doc = (content: string): FileContentDTO => ({
  path,
  content,
  language: 'markdown',
  truncated: false,
  binary: false,
});

function fakeModel(initial: string) {
  let text = initial;
  const listeners = new Set<() => void>();
  const setValue = (value: string) => {
    text = value;
    for (const listener of listeners) listener();
  };
  const offsetAt = (lineNumber: number, column: number) => {
    const breaks = [...text.matchAll(/\r\n|\n/g)];
    const preceding = breaks[lineNumber - 2];
    return (preceding ? preceding.index + preceding[0].length : 0) + column - 1;
  };
  return {
    getValue: () => text,
    setValue,
    getLanguageId: () => 'markdown',
    getPositionAt(offset: number) {
      const lines = text.slice(0, offset).split(/\r\n|\n/);
      return { lineNumber: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
    },
    onDidChangeContent(listener: () => void) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    pushStackElement: vi.fn(),
    pushEditOperations: vi.fn<BufferModel['pushEditOperations']>((_state, operations) => {
      for (const { range, text: replacement } of operations) {
        const start = offsetAt(range.startLineNumber, range.startColumn);
        const end = offsetAt(range.endLineNumber, range.endColumn);
        setValue(text.slice(0, start) + replacement + text.slice(end));
      }
    }),
  };
}

function open(content: string) {
  const model = fakeModel(content);
  return { model, buffer: openMarkdownBuffer(doc(content), model) };
}

function edit(start: number, end: number, text: string) {
  return {
    range: { startLineNumber: 1, startColumn: start, endLineNumber: 1, endColumn: end },
    text,
  };
}

afterEach(() => {
  fileSaves.dispose(path);
  getModel.mockReset();
  vi.restoreAllMocks();
});

describe('openMarkdownBuffer', () => {
  it('apply sends one edit covering only the changed span', () => {
    const { model, buffer } = open('Say old now');
    buffer.apply('Say new now');
    expect(model.pushEditOperations.mock.calls.map(([, ops]) => ops)).toEqual([
      [edit(5, 8, 'new')],
    ]);
    expect(model.pushStackElement).toHaveBeenCalledTimes(1);
    expect(buffer.text()).toBe('Say new now');
  });

  it('apply then external change fires onExternal once, not for apply', () => {
    const { model, buffer } = open('initial');
    const listener = vi.fn();
    const unsubscribe = buffer.onExternal(listener);
    const stillListening = vi.fn();
    buffer.onExternal(stillListening);
    buffer.apply('rendered');
    model.setValue('source');
    expect(listener.mock.calls).toEqual([['source']]);
    unsubscribe();
    model.setValue('after unsubscribe');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(stillListening).toHaveBeenCalledTimes(2);
    buffer.dispose();
    model.setValue('after dispose');
    expect(stillListening).toHaveBeenCalledTimes(2);
  });

  it('apply with identical text is a no-op', () => {
    const { model, buffer } = open('same');
    buffer.apply('same');
    expect(model.pushEditOperations).not.toHaveBeenCalled();
    expect(model.pushStackElement).not.toHaveBeenCalled();
  });

  it('apply never splits a CRLF pair or a surrogate pair', () => {
    const crlf = open('x\r\ny');
    crlf.buffer.apply('x\ny');
    expect(crlf.model.pushEditOperations.mock.calls.map(([, ops]) => ops)).toEqual([
      [
        {
          range: { startLineNumber: 1, startColumn: 2, endLineNumber: 2, endColumn: 1 },
          text: '\n',
        },
      ],
    ]);
    const surrogate = open('x😀y');
    surrogate.buffer.apply('x😁y');
    expect(surrogate.model.pushEditOperations.mock.calls.map(([, ops]) => ops)).toEqual([
      [edit(2, 4, '😁')],
    ]);
    const suffix = open('x😀y');
    suffix.buffer.apply('x🨀y');
    expect(suffix.model.pushEditOperations.mock.calls.map(([, ops]) => ops)).toEqual([
      [edit(2, 4, '🨀')],
    ]);
  });

  it('trigger forwards to fileSaves', () => {
    const trigger = vi.spyOn(fileSaves, 'trigger');
    const { buffer } = open('text');
    buffer.trigger('editorBlur');
    buffer.trigger('viewLeave');
    expect(trigger.mock.calls).toEqual([
      [path, 'editorBlur'],
      [path, 'viewLeave'],
    ]);
  });

  it('sync with new disk content on a clean model fires onExternal with it', () => {
    const model = fakeModel('disk');
    getModel.mockReturnValue(model);
    const buffer = openMarkdownBuffer(doc('disk'), model);
    const listener = vi.fn();
    buffer.onExternal(listener);
    buffer.sync(doc('updated on disk'));
    expect(listener.mock.calls).toEqual([['updated on disk']]);
    expect(buffer.text()).toBe('updated on disk');
    buffer.apply('unsaved');
    buffer.sync(doc('another disk update'));
    expect(buffer.text()).toBe('unsaved');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
