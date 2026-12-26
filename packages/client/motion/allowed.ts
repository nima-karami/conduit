const REDUCED = '(prefers-reduced-motion: reduce)';
/** The phone's pages are one surface, edge to edge: there are no panels to move. */
const PHONE = '(max-width: 599px)';
const FLAGS = ['data-reduce-motion', 'data-software-rendering'];

/** The person's setting, the system's, and a GPU to draw with (rendering-mode.ts). */
export function motionAllowed(): boolean {
  const { dataset } = document.documentElement;
  return (
    // A page that cannot be asked gets none.
    typeof matchMedia === 'function' &&
    dataset.reduceMotion !== 'true' &&
    dataset.softwareRendering === undefined &&
    !matchMedia(REDUCED).matches &&
    !matchMedia(PHONE).matches
  );
}

export function onMotionAllowedChange(listener: () => void): () => void {
  const queries = [matchMedia(REDUCED), matchMedia(PHONE)];
  for (const query of queries) query.addEventListener('change', listener);
  const flags = new MutationObserver(listener);
  flags.observe(document.documentElement, { attributeFilter: FLAGS });
  return () => {
    for (const query of queries) query.removeEventListener('change', listener);
    flags.disconnect();
  };
}
