import { expect, it } from 'vitest';
import { isTerminalAttachmentPath } from './terminal-images';

it('takes a printable path and refuses control characters', () => {
  expect(isTerminalAttachmentPath('/tmp/shot 1.png')).toBe(true);
  for (const value of ['', '/tmp/a\nb', '/tmp/a\x1b[0m', 'a'.repeat(4097), null])
    expect(isTerminalAttachmentPath(value)).toBe(false);
});
