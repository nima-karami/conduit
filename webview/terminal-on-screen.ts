import type { Terminal } from '@xterm/xterm';

export interface TerminalOnScreen {
  /** False from when the terminal leaves the screen until xterm draws it again. */
  readonly current: boolean;
  dispose(): void;
}

/**
 * xterm pauses off screen: it then postpones its canvas resize but not its scrollbar's, which keeps
 * the old height (test/e2e/terminal-scrollbar.e2e.mjs). A fit waits for `onReturn` instead.
 */
export function watchTerminalOnScreen(
  term: Pick<Terminal, 'element'>,
  onReturn: () => void,
): TerminalOnScreen {
  const screen = term.element?.querySelector('.xterm-screen');
  let current = true;
  let frame = 0;
  // The element and default threshold of xterm's own observer, so both see the same thing.
  const observer = new IntersectionObserver((entries) => {
    cancelAnimationFrame(frame);
    if (!entries.at(-1)?.isIntersecting) {
      current = false;
      return;
    }
    if (current) return;
    // Which of the two observers hears first is not ours to choose; by the next frame both have.
    frame = requestAnimationFrame(() => {
      current = true;
      onReturn();
    });
  });
  if (screen) observer.observe(screen);
  return {
    get current() {
      return current;
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
    },
  };
}
