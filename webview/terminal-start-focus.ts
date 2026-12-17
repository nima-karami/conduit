export function shouldFocusOnTerminalStart(pane: HTMLElement): boolean {
  const { activeElement, body } = pane.ownerDocument;
  return activeElement === null || activeElement === body || pane.contains(activeElement);
}
