/** Where a row is drawn in its list, in the list's own pixels. */
export interface RowPlace {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** A row that is gone, as a picture: not the keyboard, a query or a screen reader finds it. */
export function copyRow(element: HTMLElement, { top, left, width, height }: RowPlace): HTMLElement {
  const copy = element.cloneNode(true) as HTMLElement;
  for (const each of [copy, ...copy.querySelectorAll<HTMLElement>('[id], [data-sessionid]')]) {
    each.removeAttribute('id');
    each.removeAttribute('data-sessionid');
  }
  for (const name of ['data-agent-group', 'data-path', 'data-row', 'role', 'hidden'])
    copy.removeAttribute(name);
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  Object.assign(copy.style, {
    position: 'absolute',
    top: `${top}px`,
    left: `${left}px`,
    width: `${width}px`,
    height: `${height}px`,
    margin: '0',
    pointerEvents: 'none',
  });
  return copy;
}

/** The part of `element` that can be seen, in the window. */
export function seenPart(element: HTMLElement): { top: number; bottom: number } {
  let { top, bottom } = { top: 0, bottom: window.innerHeight };
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    if (getComputedStyle(at).overflowY === 'visible') continue;
    const box = at.getBoundingClientRect();
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  return { top, bottom };
}
