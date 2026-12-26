/**
 * Puts a list at a place and keeps it there. A key or a wheel makes the browser glide, and a glide
 * under way adds what is left of it to any position set meanwhile, so the list would stop somewhere
 * past the place. No call ends a glide; it ends with the box that scrolls.
 */
export function jumpTo(list: HTMLElement, top: number): void {
  const { display } = list.style;
  list.style.display = 'none';
  // The box goes only when the layout is worked out without it.
  list.getBoundingClientRect();
  list.style.display = display;
  list.scrollTop = top;
}
