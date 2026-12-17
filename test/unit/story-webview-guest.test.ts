// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { observeStoryGuests } from '../../storybook/fixtures/webview-guest';

afterEach(() => document.body.replaceChildren());

it.each([
  [
    'loaded',
    [
      'did-attach',
      'did-start-loading',
      'did-navigate',
      'page-title-updated',
      'dom-ready',
      'did-finish-load',
      'did-stop-loading',
    ],
  ],
  ['failed', ['did-attach', 'did-start-loading', 'did-fail-load', 'did-stop-loading']],
] as const)('emits %s guest events in order', async (state, expected) => {
  const root = document.createElement('main');
  document.body.append(root);
  const guest = document.createElement('webview');
  guest.setAttribute('src', 'https://example.com/compass');
  root.append(guest);
  const actual: string[] = [];
  for (const event of [
    'did-attach',
    'did-start-loading',
    'did-navigate',
    'page-title-updated',
    'dom-ready',
    'did-finish-load',
    'did-fail-load',
    'did-stop-loading',
  ]) {
    guest.addEventListener(event, ({ type }) => actual.push(type));
  }
  const cleanup = observeStoryGuests(root, () =>
    state === 'loaded'
      ? { state, html: '<h1>Compass workspace</h1>', title: 'Compass workspace' }
      : { state, errorCode: -105, errorDescription: 'Name not resolved' },
  );
  try {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    guest.querySelector('iframe')?.dispatchEvent(new Event('load'));
    expect(actual).toEqual(expected);
  } finally {
    cleanup();
  }
});
