import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { plural } from './count';
import { StatusMessage } from './status-message';

describe('shared UI', () => {
  it('formats singular, plural and irregular counts', () => {
    expect(plural(0, 'file')).toBe('0 files');
    expect(plural(1, 'file')).toBe('1 file');
    expect(plural(2, 'file')).toBe('2 files');
    expect(plural(2, 'entry', 'entries')).toBe('2 entries');
  });

  it('renders an accessible status paragraph', () => {
    expect(renderToStaticMarkup(<StatusMessage>Loading activity…</StatusMessage>)).toBe(
      '<p role="status">Loading activity…</p>',
    );
  });
});
