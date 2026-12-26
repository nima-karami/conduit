// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

// What the page prevents never reaches the native menu (plan P3).
let stop: (() => void) | undefined;
let shortcuts: Record<string, string> = {};

beforeAll(async () => {
  vi.resetModules();
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
  const { refuseMenuKeys } = await import('./menu-bridge');
  stop = refuseMenuKeys(window, () => shortcuts);
});
afterAll(() => {
  stop?.();
  vi.unstubAllGlobals();
  vi.resetModules();
});
afterEach(() => {
  document.body.innerHTML = '';
  shortcuts = {};
});

const FIELD = '<input>';
const TERMINAL = '<textarea class="xterm-helper-textarea"></textarea>';
const EDITOR = '<div class="monaco-editor"><textarea></textarea></div>';
const PROSE = '<div contenteditable="true" data-focus></div>';
const ROW = '<div tabindex="0" data-focus></div>';
const DIALOG = '<div role="alertdialog"><button>OK</button></div>';
const BEHIND_MODAL = '<button>Behind</button><div aria-modal="true"></div>';

function press(html: string, init: KeyboardEventInit, onTarget?: (e: Event) => void) {
  document.body.innerHTML = html;
  const el = document.querySelector<HTMLElement>('input, textarea, button, [data-focus]');
  if (!el) throw new Error('nothing to focus');
  // jsdom has no isContentEditable.
  if (el.hasAttribute('contenteditable'))
    Object.defineProperty(el, 'isContentEditable', { value: true });
  if (onTarget) el.addEventListener('keydown', onTarget);
  const event = new KeyboardEvent('keydown', {
    metaKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  el.dispatchEvent(event);
  return event.defaultPrevented ? 'refused' : 'left for the menu';
}
const HISTORY = { key: 'g', code: 'KeyG', shiftKey: true };
const SAVE = { key: 's', code: 'KeyS' };
const UNDO = { key: 'z', code: 'KeyZ' };

it.each([
  ['a field', FIELD],
  ['a rich text field', PROSE],
  ['a dialog', DIALOG],
  ['anything behind a modal', BEHIND_MODAL],
])('refuses an app key in %s, and leaves Save', (_where, html) => {
  expect(press(html, HISTORY)).toBe('refused');
  expect(press(html, { ...HISTORY, repeat: true })).toBe('refused');
  expect(press(html, SAVE)).toBe('left for the menu');
});

it('refuses Undo in a terminal, where it would undo a file move, and nothing else', () => {
  expect(press(TERMINAL, UNDO)).toBe('refused');
  expect(press(TERMINAL, HISTORY)).toBe('left for the menu');
  expect(press(FIELD, UNDO)).toBe('left for the menu');
});

it.each([
  ['the editor', EDITOR],
  ['Markdown', '<div class="markdown-editor__content" contenteditable="true" data-focus></div>'],
  ['the explorer', ROW],
])('leaves every key in %s', (_where, html) => {
  expect(press(html, HISTORY)).toBe('left for the menu');
  expect(press(html, UNDO)).toBe('left for the menu');
});

it('refuses a key whose field stops it on the way up', () => {
  expect(press(FIELD, HISTORY, (e) => e.stopPropagation())).toBe('refused');
});

it.each([
  ['the rich text editor', PROSE],
  ['a code editor in a dialog', `<div role="dialog">${EDITOR}</div>`],
])('lets %s see the key unprevented first', (_where, html) => {
  const seen: boolean[] = [];
  expect(press(html, HISTORY, (e) => seen.push(e.defaultPrevented))).toBe('refused');
  expect(seen).toEqual([false]);
});

it('never stops a key on its way to the focused element', () => {
  const seen = vi.fn();
  press(FIELD, HISTORY, seen);
  press(TERMINAL, UNDO, seen);
  expect(seen).toHaveBeenCalledTimes(2);
});

it('follows a rebind', () => {
  shortcuts = { openGitHistory: 'Mod+K' };
  expect(press(FIELD, HISTORY)).toBe('left for the menu');
  expect(press(FIELD, { key: 'k', code: 'KeyK' })).toBe('refused');
});

it.each([
  ['⌘←', 'Mod+ArrowLeft', { key: 'ArrowLeft', code: 'ArrowLeft' }],
  ['⌘⌫', 'Mod+Backspace', { key: 'Backspace', code: 'Backspace' }],
  ['⌘C', 'Mod+C', { key: 'c', code: 'KeyC' }],
  ['⌘V', 'Mod+V', { key: 'v', code: 'KeyV' }],
])('lets %s edit the text in a field when a command is bound to it', (_name, combo, key) => {
  shortcuts = { previousSession: combo };
  expect(press(FIELD, key)).toBe('left for the menu');
  expect(press(PROSE, key)).toBe('left for the menu');
});

it('leaves a key two commands share when one of them may run here', () => {
  shortcuts = { newWindow: 'Mod+N' };
  expect(press(FIELD, { key: 'n', code: 'KeyN' })).toBe('left for the menu');
  shortcuts = { openGitHistory: 'Mod+K', openReview: 'Mod+K' };
  expect(press(FIELD, { key: 'k', code: 'KeyK' })).toBe('refused');
});

it('leaves keys that no menu item has', () => {
  expect(press(FIELD, { key: 'c', code: 'KeyC' })).toBe('left for the menu');
  expect(press(FIELD, { key: 'n', code: 'KeyN', shiftKey: true })).toBe('left for the menu');
  shortcuts = { openGitHistory: 'Ctrl+K' };
  expect(press(FIELD, { key: 'k', code: 'KeyK', metaKey: false, ctrlKey: true })).toBe(
    'left for the menu',
  );
});

it('knows the key by its place when the layout or Option types another character', () => {
  expect(press(FIELD, { ...HISTORY, key: 'И' })).toBe('refused');
  shortcuts = { openGitHistory: 'Mod+Alt+B' };
  expect(press(FIELD, { key: '∫', code: 'KeyB', altKey: true })).toBe('refused');
});

it.each(['w', 'p', 'n', 'P', 'F'])('leaves Command %s in Markdown for the menu', (key) => {
  const markdown = '<div class="markdown-editor__content" contenteditable="true" data-focus></div>';
  expect(
    press(markdown, {
      key: key.toLowerCase(),
      code: `Key${key.toUpperCase()}`,
      shiftKey: key === key.toUpperCase(),
    }),
  ).toBe('left for the menu');
});

it('stops when told to', () => {
  stop?.();
  expect(press(FIELD, HISTORY)).toBe('left for the menu');
});
