/** Where a page says whether its person is looking at it. A test's global has neither. */
interface Page {
  document?: { hasFocus(): boolean };
  addEventListener?(type: 'focus' | 'blur', listener: () => void): void;
  removeEventListener?(type: 'focus' | 'blur', listener: () => void): void;
}

const APART_MS = 1000;

/**
 * Tells a machine that this window is one, and when it gets or loses the person's attention. At
 * most once a second: the last state within one is said at its end.
 */
export function watchWindowFocus(
  send: (focused: boolean) => void,
  page: Page = globalThis,
): () => void {
  let said: boolean | null = null;
  let waiting: ReturnType<typeof setTimeout> | null = null;
  let last = Number.NEGATIVE_INFINITY;
  const focused = () => page.document?.hasFocus() ?? false;
  function say() {
    waiting = null;
    const now = focused();
    if (now === said) return;
    said = now;
    last = Date.now();
    send(now);
  }
  function changed() {
    if (waiting !== null) return;
    const wait = last + APART_MS - Date.now();
    if (wait <= 0) say();
    else waiting = setTimeout(say, wait);
  }
  say();
  page.addEventListener?.('focus', changed);
  page.addEventListener?.('blur', changed);
  return () => {
    if (waiting !== null) clearTimeout(waiting);
    page.removeEventListener?.('focus', changed);
    page.removeEventListener?.('blur', changed);
  };
}
