import { describe, expect, it } from 'vitest';
import { stripAnsi } from './ansi';

const ESC = '\u001b';

describe('stripAnsi', () => {
  it('drops SGR colour runs and keeps the text', () => {
    expect(stripAnsi(`${ESC}[31mfailed${ESC}[0m`)).toBe('failed');
  });

  it('drops cursor / erase CSI sequences a TUI repaints with', () => {
    expect(stripAnsi(`${ESC}[2J${ESC}[H${ESC}[1;32Hready`)).toBe('ready');
  });

  it('drops an OSC title terminated by BEL or by ST', () => {
    expect(stripAnsi(`${ESC}]0;conduit — claude\u0007done`)).toBe('done');
    expect(stripAnsi(`${ESC}]7;file:///c/src${ESC}\\done`)).toBe('done');
  });

  it('drops charset-designation and other short escapes', () => {
    expect(stripAnsi(`${ESC}(Bplain`)).toBe('plain');
    expect(stripAnsi(`${ESC}=plain`)).toBe('plain');
  });

  it('swallows a sequence truncated by the head of the tail window', () => {
    // The buffer is a trailing window, so a half-sequence at either end is normal.
    expect(stripAnsi(`${ESC}[38;5;`)).toBe('');
  });

  it('leaves text with no escapes untouched', () => {
    expect(stripAnsi('PS C:\\src\\conduit>')).toBe('PS C:\\src\\conduit>');
  });
});
