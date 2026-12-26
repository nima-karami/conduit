// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';
import { holdKeyboard, releaseKeyboard, shouldFocusOnTerminalStart } from './terminal-start-focus';

function appendPane() {
  const pane = document.createElement('div');
  document.body.append(pane);
  return pane;
}

afterEach(() => {
  releaseKeyboard();
  document.body.replaceChildren();
});

describe('terminal startup focus', () => {
  it('allows focus when the body owns it', () => {
    const pane = appendPane();
    expect(document.activeElement).toBe(document.body);
    expect(shouldFocusOnTerminalStart(pane)).toBe(true);
  });

  it('allows focus when there is no active element', () => {
    const pane = document.implementation.createDocument(null, 'pane').createElement('div');
    expect(pane.ownerDocument.activeElement).toBeNull();
    expect(shouldFocusOnTerminalStart(pane)).toBe(true);
  });

  it('allows focus already inside the pane', () => {
    const pane = appendPane();
    const input = document.createElement('textarea');
    pane.append(input);
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(shouldFocusOnTerminalStart(pane)).toBe(true);
  });

  it('preserves focus on a control outside the pane', () => {
    const pane = appendPane();
    const input = document.createElement('textarea');
    document.body.append(input);
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(shouldFocusOnTerminalStart(pane)).toBe(false);
  });

  it('leaves the keyboard alone after a loss, however much is typed, until something is picked', () => {
    const pane = appendPane();
    holdKeyboard();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', bubbles: true }));
    expect(shouldFocusOnTerminalStart(pane)).toBe(false);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(shouldFocusOnTerminalStart(pane)).toBe(true);

    holdKeyboard();
    const row = document.createElement('button');
    document.body.append(row);
    row.focus();
    row.blur();
    expect(shouldFocusOnTerminalStart(pane)).toBe(true);
  });
});
