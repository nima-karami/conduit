// Entry of start.js: what the page's HTML already shows begins to move, before the app's code is in.
// It touches nothing of the app and leaves no global behind.

import { REDUCED } from '../motion/system';

const SIZE = 132;
/** The room that drawLogo leaves around the logo to swing into. */
const PAD = 0.32;
const STILL_MS = 150;
const SEEN = 'conduit.started';

const script = document.currentScript as HTMLScriptElement;

/** Only a real start plays the entrance: not a reload, a recovery or a further window. */
function isFirst(): boolean {
  const [navigation] = performance.getEntriesByType('navigation');
  const first =
    (navigation as PerformanceNavigationTiming | undefined)?.type === 'navigate' &&
    !sessionStorage.getItem(SEEN) &&
    new URLSearchParams(location.search).get('window') !== 'more';
  sessionStorage.setItem(SEEN, '1');
  return first;
}

/** The tagline's letters come into focus one after another, from the middle out. */
function ripple(line: HTMLElement): void {
  const text = line.textContent ?? '';
  const spoken = document.createElement('span');
  spoken.className = 'sr-only';
  spoken.textContent = text;
  const shown = document.createElement('span');
  shown.setAttribute('aria-hidden', 'true');
  const middle = (text.length - 1) / 2;
  for (const [i, letter] of [...text].entries()) {
    const span = document.createElement('span');
    span.textContent = letter;
    span.style.animationDelay = `${STILL_MS + Math.abs(i - middle) * 22}ms`;
    shown.append(span);
  }
  line.replaceChildren(spoken, shown);
}

/** The logo moves in a worker, so that evaluating the app's code doesn't stop it. */
function sway(startScreen: HTMLElement, picture: HTMLImageElement): void {
  const worker = new Worker(new URL('start-worker.js', script.src));
  let over = false;
  startScreen.addEventListener('still', () => {
    over = true;
    worker.postMessage('still');
  });
  startScreen.addEventListener('end', () => {
    over = true;
    worker.terminate();
  });
  // Until then the picture stays: the worker's code may be slow to come, or not come at all.
  worker.addEventListener('message', ({ data: since }: MessageEvent<number>) => {
    if (over) return;
    startScreen.dataset.since = String(since);
    const wait = Math.max(0, since - performance.timeOrigin - performance.now());
    picture.style.setProperty('--start-after', `${wait}ms`);
    picture.dataset.drawn = '';
  });
  void picture
    .decode()
    .then(() => createImageBitmap(picture))
    .then((bitmap) => {
      if (over) return;
      const scale = Math.min(2, window.devicePixelRatio || 1);
      // As drawLogo sizes its canvas: a transferred one can't be styled from the worker.
      const side =
        2 * Math.round((SIZE * (1 + 2 * PAD) * scale) / 2) + (Math.round(SIZE * scale) % 2);
      const canvas = document.createElement('canvas');
      canvas.dataset.waiting = '';
      canvas.setAttribute('aria-hidden', 'true');
      canvas.style.width = canvas.style.height = `${side / scale}px`;
      // Around the same centre as the picture (./start.css).
      canvas.style.left = `calc(50% - ${side / scale / 2}px)`;
      canvas.style.top = `calc(50% - ${24 + side / scale / 2}px)`;
      startScreen.append(canvas);
      const drawing = canvas.transferControlToOffscreen();
      const since = performance.timeOrigin + performance.now() + STILL_MS;
      worker.postMessage({ canvas: drawing, bitmap, since, scale }, [drawing, bitmap]);
    });
}

document.documentElement.dataset.start = isFirst() ? 'first' : 'again';
const startScreen = document.getElementById('start');
const picture = startScreen?.querySelector('img');
const line = startScreen?.querySelector('p');
if (startScreen && picture && line && !matchMedia(REDUCED).matches) {
  ripple(line);
  if (typeof OffscreenCanvas !== 'undefined') sway(startScreen, picture);
}
