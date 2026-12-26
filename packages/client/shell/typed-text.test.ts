// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';
import { watchTypedText } from './typed-text';

let typed: ReturnType<typeof watchTypedText>;
beforeEach(() => {
  typed = watchTypedText();
});
afterEach(() => {
  typed.stop();
  document.body.replaceChildren();
});
function type(html: string, text = 'half a message') {
  document.body.innerHTML = html;
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  if (!field) throw new Error('no field');
  field.value = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  return field;
}

it.each([
  ['a message', '<textarea></textarea>'],
  ['a name in a dialog', '<div role="dialog"><input></div>'],
  ['a field of a form', '<form><input></form>'],
])('%s waits until it is sent', (_what, html) => {
  const field = type(html);
  expect(typed.waiting()).toBe(true);
  field.value = '';
  expect(typed.waiting()).toBe(false);
});

it('what went with its dialog waits no more', () => {
  type('<div role="dialog"><input></div>');
  document.body.replaceChildren();
  expect(typed.waiting()).toBe(false);
});

it('a name that was only shown was not typed', () => {
  document.body.innerHTML = '<div role="dialog"><input value="Deploy"></div>';
  expect(typed.waiting()).toBe(false);
});

it.each([
  ['a search', '<input aria-label="Filter">'],
  ['a search in a dialog', '<div role="dialog"><input role="combobox"></div>'],
  ['a terminal', '<div class="xterm"><textarea></textarea></div>'],
  ['a file', '<div class="monaco-editor"><textarea></textarea></div>'],
])('%s asks nothing', (_what, html) => {
  type(html);
  expect(typed.waiting()).toBe(false);
});

it.each(['true', 'plaintext-only'])('warns while text is composing in a %s editor', (mode) => {
  const host = document.createElement('div');
  host.setAttribute('contenteditable', mode);
  const paragraph = host.appendChild(document.createElement('p'));
  paragraph.textContent = 'Saved text';
  document.body.append(host);
  expect(typed.waiting()).toBe(false);
  paragraph.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '書' }));
  expect(typed.waiting()).toBe(true);
  paragraph.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '書' }));
  expect(typed.waiting()).toBe(false);
  host.dispatchEvent(new InputEvent('input', { bubbles: true, data: ' saved' }));
  expect(typed.waiting()).toBe(false);
});

it('warns for composing input until the editing host goes away', () => {
  const host = document.createElement('div');
  host.setAttribute('contenteditable', '');
  document.body.append(host);
  host.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: '書' }));
  expect(typed.waiting()).toBe(true);
  host.remove();
  expect(typed.waiting()).toBe(false);
});

it('ignores composition on a read-only island in an editable document', () => {
  document.body.innerHTML =
    '<div contenteditable="true"><span contenteditable="false"></span></div>';
  document
    .querySelector('span')
    ?.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '書' }));
  expect(typed.waiting()).toBe(false);
});
