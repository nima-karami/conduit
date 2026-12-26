import { expect, it } from 'vitest';
import { phoneKeyData, phonePasteData } from './phone-terminal-input';

it('keeps xterm paste line endings and brackets', () => {
  expect(phonePasteData('one\r\ntwo\nthree', false)).toBe('one\rtwo\rthree');
  expect(phonePasteData('one\ntwo', true)).toBe('\x1b[200~one\rtwo\x1b[201~');
});

it('sends cursor-mode keys and control chords to the terminal', () => {
  expect(phoneKeyData('ArrowUp', false, true)).toBe('\x1bOA');
  expect(phoneKeyData('ArrowUp', false, false)).toBe('\x1b[A');
  expect(phoneKeyData('ArrowUp', true, true)).toBe('\x1b[1;5A');
  expect(phoneKeyData('c', true, false)).toBe('\x03');
  expect(phoneKeyData('Escape', false, false)).toBe('\x1b');
  expect(phoneKeyData('Tab', false, false)).toBe('\t');
});
