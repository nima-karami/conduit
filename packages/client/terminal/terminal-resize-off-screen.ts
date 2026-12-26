import type { IDisposable, Terminal } from '@xterm/xterm';

/**
 * xterm pauses off screen: a resize then postpones its canvas but not its scrollbar, which is laid
 * out on the old canvas and stays so (test/e2e/scenarios/terminal/terminal-scrollbar.e2e.mjs). An option change is
 * never postponed and brings the canvas size up to date first. Waiting for the screen instead costs
 * a drawn frame, about a second when the window is throttled. Call after `open`.
 */
export function keepScrollbarInStep(term: Pick<Terminal, 'onResize' | 'options'>): IDisposable {
  return term.onResize(() => {
    const { wordSeparator } = term.options;
    term.options.wordSeparator = `${wordSeparator} `;
    term.options.wordSeparator = wordSeparator;
  });
}
