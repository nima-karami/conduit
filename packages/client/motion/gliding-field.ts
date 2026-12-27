import { motionAllowed } from './allowed';
import { inSteps, play } from './frames';
import { Spring } from './piece';
import './gliding-field.css';

const STILL = 0.02;
/** The words of the one field are gone before those of the other are there. */
const GOES_S = 0.09;
const COMES_S = 0.18;

interface Glide {
  /** How far the field drawn is from the element's own two ends. */
  ends(): readonly [left: number, right: number];
  stop(): void;
}
const gliding = new WeakMap<HTMLElement, Glide>();

/** Where the field is drawn, which on its way is not where its element is. */
function drawn(field: HTMLElement): readonly [left: number, right: number] {
  const { left, right } = field.getBoundingClientRect();
  const [start, end] = gliding.get(field)?.ends() ?? [0, 0];
  return [left + start, right - end];
}

const wordsOf = (field: HTMLElement) => field.querySelector<HTMLElement>('[data-glide="words"]');

function farewell(field: HTMLElement): HTMLElement | null {
  const words = wordsOf(field);
  if (!words) return null;
  const copy = document.createElement('span');
  if (words instanceof HTMLInputElement) copy.textContent = words.value || words.placeholder;
  else copy.append(...words.cloneNode(true).childNodes);
  const { fontSize, fontWeight, color, columnGap } = getComputedStyle(words);
  const typed = words instanceof HTMLInputElement && !words.value;
  const { color: hint } = typed ? getComputedStyle(words, '::placeholder') : { color };
  Object.assign(copy.style, { fontSize, fontWeight, color: hint || color, columnGap });
  copy.className = 'gliding-words';
  copy.setAttribute('aria-hidden', 'true');
  return copy;
}

/**
 * One field takes the place of another as if it were the same one: it starts where `from` is drawn
 * and widens, or narrows, to its own place, with what is in it held to its two ends.
 */
export function glide(to: HTMLElement, from: HTMLElement): void {
  const [left, right] = drawn(from);
  gliding.get(to)?.stop();
  const own = to.getBoundingClientRect();
  if (!motionAllowed() || right <= left || !own.width) return;
  const [start, end] = [left - own.left, own.right - right];
  const old = farewell(from);
  if (old) to.append(old);
  const words = wordsOf(to);
  const way = new Spring(1, 190, 24);
  way.target = 0;
  let age = 0;
  const paint = () => {
    to.style.setProperty('--glide-start', `${(start * way.value).toFixed(2)}px`);
    to.style.setProperty('--glide-end', `${(end * way.value).toFixed(2)}px`);
    old?.style.setProperty('opacity', Math.max(0, 1 - age / GOES_S).toFixed(3));
    const shown = Math.min(1, Math.max(0, (age - GOES_S / 2) / COMES_S));
    words?.style.setProperty('opacity', shown.toFixed(3));
  };
  paint();
  const stop = play(
    (seconds) => {
      age += seconds;
      inSteps(seconds, (part) => way.step(part));
      paint();
      return way.unrest > STILL || age < COMES_S + GOES_S;
    },
    () => {
      gliding.delete(to);
      old?.remove();
      words?.style.removeProperty('opacity');
      to.style.removeProperty('--glide-start');
      to.style.removeProperty('--glide-end');
    },
  );
  gliding.set(to, { stop, ends: () => [start * way.value, end * way.value] });
}
