import { Terminal } from '@xterm/headless';
import { describe, expect, it, vi } from 'vitest';
import {
  createKittyKeyHandler,
  encodeKey,
  KittyKeyboardState,
  registerKittyKeyboardHandlers,
} from '../../webview/kitty-keyboard';

const write = (term: Terminal, data: string) =>
  new Promise<void>((resolve) => term.write(data, resolve));

function key(partial: {
  key: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  keyCode?: number;
}) {
  return {
    key: partial.key,
    ctrlKey: partial.ctrlKey ?? false,
    shiftKey: partial.shiftKey ?? false,
    altKey: partial.altKey ?? false,
    metaKey: partial.metaKey ?? false,
    keyCode: partial.keyCode,
  };
}

describe('KittyKeyboardState via CSI handlers', () => {
  it('push/pop/set semantics on the main screen', async () => {
    const term = new Terminal({ cols: 20, rows: 4, allowProposedApi: true });
    const state = new KittyKeyboardState();
    registerKittyKeyboardHandlers(term, state);

    await write(term, '\x1b[>3u');
    expect(state.currentFlags(false)).toBe(3);
    await write(term, '\x1b[=2;2u');
    expect(state.currentFlags(false)).toBe(3);
    await write(term, '\x1b[=1;3u');
    expect(state.currentFlags(false)).toBe(2);
    await write(term, '\x1b[>5u');
    expect(state.currentFlags(false)).toBe(5);
    await write(term, '\x1b[<u');
    expect(state.currentFlags(false)).toBe(2);
    await write(term, '\x1b[<2u');
    expect(state.currentFlags(false)).toBe(0);

    term.dispose();
  });

  it('keeps separate stacks for main and alternate screens', async () => {
    const term = new Terminal({ cols: 20, rows: 4, allowProposedApi: true });
    const state = new KittyKeyboardState();
    registerKittyKeyboardHandlers(term, state);

    await write(term, '\x1b[>1u');
    expect(state.currentFlags(false)).toBe(1);
    expect(state.currentFlags(true)).toBe(0);

    await write(term, '\x1b[?1049h');
    await write(term, '\x1b[>2u');
    expect(state.currentFlags(true)).toBe(2);
    expect(state.currentFlags(false)).toBe(1);

    await write(term, '\x1b[?1049l');
    expect(state.currentFlags(false)).toBe(1);
    expect(state.currentFlags(true)).toBe(2);

    term.dispose();
  });

  it('clears both stacks on RIS', async () => {
    const term = new Terminal({ cols: 20, rows: 4, allowProposedApi: true });
    const state = new KittyKeyboardState();
    registerKittyKeyboardHandlers(term, state);

    await write(term, '\x1b[>1u\x1b[?1049h\x1b[>2u');
    expect(state.currentFlags(false)).toBe(1);
    expect(state.currentFlags(true)).toBe(2);
    await write(term, '\x1bc');
    expect(state.currentFlags(false)).toBe(0);
    expect(state.currentFlags(true)).toBe(0);

    term.dispose();
  });
});

describe('encodeKey', () => {
  it('returns null when flags are zero', () => {
    expect(encodeKey(key({ key: 'Enter', ctrlKey: true }), 0)).toBeNull();
    expect(encodeKey(key({ key: 'Escape' }), 0)).toBeNull();
  });

  it('encodes modified Enter, Tab, Backspace and plain Escape at flag 1', () => {
    const f = 1;
    expect(encodeKey(key({ key: 'Enter', ctrlKey: true }), f)).toBe('\x1b[13;5u');
    expect(encodeKey(key({ key: 'Enter', shiftKey: true }), f)).toBe('\x1b[13;2u');
    expect(encodeKey(key({ key: 'Enter', altKey: true }), f)).toBe('\x1b[13;3u');
    expect(encodeKey(key({ key: 'Enter', ctrlKey: true, shiftKey: true }), f)).toBe('\x1b[13;6u');
    expect(encodeKey(key({ key: 'Escape' }), f)).toBe('\x1b[27u');
    expect(encodeKey(key({ key: 'Tab', ctrlKey: true }), f)).toBe('\x1b[9;5u');
    expect(encodeKey(key({ key: 'Tab', shiftKey: true }), f)).toBe('\x1b[9;2u');
  });

  it('leaves plain Enter, Tab and Backspace as legacy (null)', () => {
    const f = 1;
    expect(encodeKey(key({ key: 'Enter' }), f)).toBeNull();
    expect(encodeKey(key({ key: 'Tab' }), f)).toBeNull();
    expect(encodeKey(key({ key: 'Backspace' }), f)).toBeNull();
  });

  it('sends Ctrl and Alt letters as the letter with modifiers, never as the key they collide with', () => {
    const f = 1;
    expect(encodeKey(key({ key: 'm', ctrlKey: true }), f)).toBe('\x1b[109;5u');
    expect(encodeKey(key({ key: 'i', ctrlKey: true }), f)).toBe('\x1b[105;5u');
    expect(encodeKey(key({ key: 'h', ctrlKey: true }), f)).toBe('\x1b[104;5u');
    expect(encodeKey(key({ key: 'c', ctrlKey: true }), f)).toBe('\x1b[99;5u');
    expect(encodeKey(key({ key: 'X', ctrlKey: true, shiftKey: true }), f)).toBe('\x1b[120;6u');
    expect(encodeKey(key({ key: 'x', altKey: true }), f)).toBe('\x1b[120;3u');
    expect(encodeKey(key({ key: '[', ctrlKey: true }), f)).toBe('\x1b[91;5u');
  });

  it('uses 127 for Backspace with modifiers, and leaves shifted text as text', () => {
    const f = 1;
    expect(encodeKey(key({ key: 'Backspace', ctrlKey: true }), f)).toBe('\x1b[127;5u');
    expect(encodeKey(key({ key: 'A', shiftKey: true }), f)).toBeNull();
    expect(encodeKey(key({ key: 'a' }), f)).toBeNull();
    expect(encodeKey(key({ key: '@', ctrlKey: true, altKey: true }), f)).toBeNull();
  });

  it('treats higher flag bits like disambiguate (flag 1) encoding', () => {
    expect(encodeKey(key({ key: 'Enter', ctrlKey: true }), 2)).toBe('\x1b[13;5u');
  });
});

describe('createKittyKeyHandler with the flags on', () => {
  const setup = async (mac: boolean, sequence = '\x1b[>1u') => {
    const term = new Terminal({ allowProposedApi: true });
    const state = new KittyKeyboardState();
    registerKittyKeyboardHandlers(term, state);
    if (sequence) await write(term, sequence);
    const input = vi.fn();
    const handler = createKittyKeyHandler({ buffer: term.buffer, input }, state, mac);
    return (type: string, k: Parameters<typeof key>[0]) => {
      input.mockClear();
      const ev = { ...key(k), type, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      const passed = handler(ev);
      return {
        passed,
        prevented: ev.preventDefault.mock.calls.length > 0,
        sent: input.mock.calls.map(([data]) => data),
      };
    };
  };
  const through = { passed: true, prevented: false, sent: [] };

  it.each([
    { key: 'q' },
    { key: 'h' },
    { key: 'm' },
    { key: 'a' },
    { key: 'W', shiftKey: true },
    { key: 'f', ctrlKey: true },
    { key: '1' },
    { key: ',' },
    { key: 'ç', altKey: true },
  ])('on a Mac lets Command with %j reach the app and the menu', async (k) => {
    const press = await setup(true);
    for (const type of ['keydown', 'keypress', 'keyup'])
      expect(press(type, { ...k, metaKey: true })).toEqual(through);
  });

  it('on a Mac still sends Command with Enter, Backspace, Tab and Escape', async () => {
    const press = await setup(true);
    const sent = (k: string) => press('keydown', { key: k, metaKey: true }).sent;
    expect(sent('Enter')).toEqual(['\x1b[13;9u']);
    expect(sent('Backspace')).toEqual(['\x1b[127;9u']);
    expect(sent('Tab')).toEqual(['\x1b[9;9u']);
    expect(sent('Escape')).toEqual(['\x1b[27;9u']);
  });

  it('on a Mac still sends Control and Option chords', async () => {
    const press = await setup(true);
    expect(press('keydown', { key: 'c', ctrlKey: true }).sent).toEqual(['\x1b[99;5u']);
    expect(press('keydown', { key: 'x', altKey: true }).sent).toEqual(['\x1b[120;3u']);
  });

  it('elsewhere encodes the Windows key as before, once per press', async () => {
    const press = await setup(false);
    expect(press('keydown', { key: 'q', metaKey: true })).toEqual({
      passed: false,
      prevented: true,
      sent: ['\x1b[113;9u'],
    });
    expect(press('keyup', { key: 'q', metaKey: true })).toEqual({
      passed: false,
      prevented: true,
      sent: [],
    });
  });

  it('keeps Tab from moving focus, and passes everything else, with the flags off', async () => {
    const press = await setup(true, '');
    expect(press('keydown', { key: 'Tab' })).toEqual({ ...through, prevented: true });
    expect(press('keydown', { key: 'c', ctrlKey: true })).toEqual(through);
  });
});
