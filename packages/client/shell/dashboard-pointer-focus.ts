import type { FocusEvent, KeyboardEvent, PointerEvent } from 'react';

const MARK = 'data-pointer-focus';
/** The keys that work a control from the keyboard. */
const KEYS = new Set([
  'Tab',
  'Enter',
  ' ',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ContextMenu',
  'F10',
]);

const PANE = 'pane';

/** For a whole pane or stage the app focuses: only Tab back onto it draws its ring. */
export function focusWithoutRing(el: HTMLElement, options?: FocusOptions) {
  el.setAttribute(MARK, PANE);
  el.focus(options);
  if (document.activeElement !== el) el.removeAttribute(MARK);
}

/**
 * For a field a button opens. Browsers draw the ring on every focused text field; the caret is
 * enough where the mouse opened it.
 */
export function focusOpened(field: HTMLElement | null, byMouse: boolean) {
  if (!field) return;
  if (byMouse) focusWithoutRing(field);
  else field.focus();
}

/** A click made with a key has no presses to count. */
export const isMouseClick = (click: { detail: number }) => click.detail > 0;

/**
 * Chrome turns the keyboard ring on at any key press, a lone Shift or a screenshot's keys included,
 * so a place picked with the mouse grew a ring for nothing. The mark holds the ring back until a key
 * that works the controls is pressed.
 */
export const quietPointerFocus = {
  onPointerDownCapture({ target }: PointerEvent) {
    if (!(target instanceof Element)) return;
    const el = target.closest('button, [tabindex]');
    if (el && !el.hasAttribute(MARK)) el.setAttribute(MARK, '');
  },
  onKeyDownCapture({ key, target }: KeyboardEvent) {
    // A pane keeps its mark while in use: arrows scroll it and Escape unwinds inside it.
    if (KEYS.has(key) && target instanceof Element && target.getAttribute(MARK) !== PANE)
      target.removeAttribute(MARK);
  },
  onBlurCapture({ target }: FocusEvent) {
    // The window losing focus blurs too, and the element gets it back unasked.
    if (target !== document.activeElement) target.removeAttribute(MARK);
  },
};
