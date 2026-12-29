import { boundTerminalMemory } from '@conduit/workspace/terminal-memory';
import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { matchConhostCellWidths } from './terminal-conpty';

const tags = (region: string) =>
  `\u{1f3f4}${[...region].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')}\u{e007f}`;

const TEXTS = [
  ['the flag of Scotland', tags('gbsct')],
  ['the flags of England and Wales', tags('gbeng') + tags('gbwls')],
  [
    'a family with skin tones',
    '\u{1f468}\u{1f3fd}\u200d\u{1f469}\u{1f3ff}\u200d\u{1f467}\u{1f3fb}\u200d\u{1f466}\u{1f3fe}',
  ],
  ['Vietnamese, composed', 'Ti\u1ebfng Vi\u1ec7t'],
  ['Vietnamese, in parts', 'Tie\u0302\u0301ng Vie\u0323\u0302t'],
  ['Thai', '\u0e17\u0e35\u0e48\u0e19\u0e35\u0e48 \u0e19\u0e49\u0e33 \u0e1b\u0e39\u0e48'],
  [
    'Devanagari',
    '\u0915\u094d\u0937\u0924\u094d\u0930\u093f\u092f \u0939\u093f\u0928\u094d\u0926\u0940',
  ],
] as const;

describe('the memory bounds and text people write', () => {
  it.each(TEXTS)('leave %s whole', async (_name, text) => {
    for (const windowsWidths of [false, true]) {
      const term = new Terminal({ cols: 60, rows: 3, allowProposedApi: true });
      if (windowsWidths) matchConhostCellWidths(term);
      expect(boundTerminalMemory(term)).toBe('bounded');
      await new Promise<void>((done) => term.write(text, done));
      expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe(text);
    }
  });
});
