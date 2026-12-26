let held: AbortController | null = null;

/**
 * The agent on screen went away by itself and another one takes its place. What the person is still
 * typing was not meant for that one, so it waits until they click or focus something.
 */
export function holdKeyboard(): void {
  releaseKeyboard();
  held = new AbortController();
  const until = { capture: true, signal: held.signal };
  document.addEventListener('pointerdown', releaseKeyboard, until);
  document.addEventListener('focusin', releaseKeyboard, until);
}
export function releaseKeyboard(): void {
  held?.abort();
  held = null;
}

export function shouldFocusOnTerminalStart(pane: HTMLElement): boolean {
  const { activeElement, body } = pane.ownerDocument;
  if (pane.contains(activeElement)) return true;
  return !held && (activeElement === null || activeElement === body);
}
