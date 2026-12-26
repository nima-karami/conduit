import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NoteComposer } from './note-thread';

describe('NoteComposer keys', () => {
  const html = renderToStaticMarkup(
    createElement(NoteComposer, { label: 'Note', onSave: () => {}, onCancel: () => {} }),
  );

  it('names its keys on Save instead of a line under the field', () => {
    expect(html).toMatch(/<button[^>]*title="[^"]*to save · Esc to cancel"[^>]*>Save</);
    expect(html).not.toContain('rnote-composer__hint');
  });
});
