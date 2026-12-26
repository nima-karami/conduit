import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlanCommentsPanel } from './plan-comments-panel';

describe('PlanCommentsPanel with no comments', () => {
  const nothing = () => {};
  const html = renderToStaticMarkup(
    createElement(PlanCommentsPanel, {
      anchored: [],
      blocks: [],
      disabled: false,
      onAdd: nothing,
      onEdit: nothing,
      onResolve: nothing,
      onDelete: nothing,
      onReattach: nothing,
      onJump: nothing,
    }),
  );

  it('keeps the block shortcut on Add comment, for the pointer and for assistive tech', () => {
    expect(html).toMatch(/<button[^>]*title="Or press c on a block"[^>]*aria-keyshortcuts="c"/);
    expect(html).toContain('No comments yet.');
  });
});
