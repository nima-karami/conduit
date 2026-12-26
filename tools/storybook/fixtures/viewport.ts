/** The render check's window is always wide, so a narrow or phone story answers the app's own
 *  width queries for it. Returns the story's cleanup. */
export function atWindowSize(size: 'narrow' | 'phone') {
  return () => {
    const real = window.matchMedia;
    const answers: Record<string, boolean> = {
      '(min-width: 1024px)': false,
      '(max-width: 599px)': size === 'phone',
    };
    window.matchMedia = (query) =>
      real.call(window, query in answers ? (answers[query] ? 'all' : 'not all') : query);
    return () => {
      window.matchMedia = real;
    };
  };
}
