// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Spinner } from './spinner';

describe('Spinner', () => {
  it('is decorative, so the words beside it are said once', () => {
    expect(renderToStaticMarkup(createElement(Spinner))).toBe(
      '<span class="spinner" aria-hidden="true"></span>',
    );
  });
});
