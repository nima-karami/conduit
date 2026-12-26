// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { UnsavedText } from './kept-text';

const ME = 'me';
const note: UnsavedText = {
  path: '/w/note.md',
  session: 'a',
  baseline: 'old',
  text: 'mine',
  conflict: false,
};
const other: UnsavedText = {
  path: '/w/other.md',
  session: 'b',
  baseline: '',
  text: 'more',
  conflict: true,
};

/** What the page loaded after a sign-in knows. */
async function freshPage() {
  vi.resetModules();
  return import('./kept-text');
}
let page: Awaited<ReturnType<typeof freshPage>>;
beforeEach(async () => {
  page = await freshPage();
});
afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it('gives the text back to the person it belongs to, on the page after a sign-in', async () => {
  page.keepText(ME, [note]);
  const next = await freshPage();
  expect(next.keptFor(ME)).toEqual([note]);
  next.givenBack(note.path);
  expect(next.keptFor(ME)).toEqual([]);
  expect(sessionStorage).toHaveLength(0);
});

it('never gives it to someone else, and doesn’t keep it past their sign-in', async () => {
  page.keepText(ME, [note]);
  const theirs = await freshPage();
  expect(theirs.keptFor('someone')).toEqual([]);
  expect(sessionStorage).toHaveLength(0);
  expect((await freshPage()).keptFor(ME)).toEqual([]);
});

it('a second loss adds to what wasn’t given back yet', () => {
  page.keepText(ME, [note, other]);
  page.keepText(ME, [{ ...note, text: 'newer' }]);
  expect(page.keptFor(ME)).toEqual([other, { ...note, text: 'newer' }]);
});

it('asks before the tab goes, but not on the way to a sign-in, and asks again after that', () => {
  expect(page.asksBeforeLeaving()).toBe(false);
  page.keepText(ME, [note]);
  expect(page.asksBeforeLeaving()).toBe(true);
  page.leavingToSignIn();
  expect(page.asksBeforeLeaving()).toBe(false);
  expect(page.asksBeforeLeaving()).toBe(true);
});

it('one file the browser has no room for costs no other file its text', async () => {
  const large = { ...note, path: '/w/large.md', text: 'x'.repeat(6_000_000) };
  page.keepText(ME, [large, note]);
  expect(page.keptFor(ME)).toEqual([note, large]);
  expect(page.notStored()).toEqual([large]);
  page.leavingToSignIn();
  expect(page.asksBeforeLeaving()).toBe(true);
  expect((await freshPage()).keptFor(ME)).toEqual([note]);

  page.givenBack(large.path);
  expect(page.notStored()).toEqual([]);
  page.leavingToSignIn();
  expect(page.asksBeforeLeaving()).toBe(false);
});

it('doesn’t bring back an older text when there was no room for the newer one', async () => {
  page.keepText(ME, [note]);
  page.keepText(ME, [{ ...note, text: 'x'.repeat(6_000_000) }]);
  expect((await freshPage()).keptFor(ME)).toEqual([]);
});

it('starts empty from something it can’t read', async () => {
  sessionStorage.setItem('conduit.unsaved-text:/w/note.md', '{"person":1}');
  expect((await freshPage()).keptFor(ME)).toEqual([]);
});
