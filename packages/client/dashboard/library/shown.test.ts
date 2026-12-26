import { expect, it } from 'vitest';
import { shown, shownFile } from './shown';

it('leaves emoji and ordinary text whole, and writes out what hides', () => {
  expect(shown('⚠️ 👩🏽\u200d💻 café')).toBe('⚠️ 👩🏽\u200d💻 café');
  expect(shown('a\u200db\ufe0f')).toBe('a⟦U+200D⟧b⟦U+FE0F⟧');
});
it('a blank that has a shape of its own is written out too', () => {
  expect(shown('a\u2800b')).toBe('a⟦U+2800⟧b');
});
it('line endings are not counted as hidden, a lone return is', () => {
  expect(shownFile('a\r\nb\nc\rd\n').count).toBe(1);
});
it('keeps lines only where a text has lines', () => {
  expect(shown('a\r\n\tb', true)).toBe('a\r\n\tb');
  expect(shown('a\nb')).toBe('a b');
  expect(shown('a\rb', true)).toBe('a⟦U+000D⟧b');
});
it('a mark typed into a text can’t pass for a real one', () => {
  expect(shown('⟦U+202E⟧')).toBe('⟦U+27E6⟧U+202E⟦U+27E7⟧');
  expect(shownFile('⟦\n')).toEqual({ text: '⟦U+27E6⟧⟦U+000A⟧\n', count: 0 });
});
