// Draws the waiting logo into the start screen's canvas (./start-screen.ts).
import { drawLogo, type Logo, loadLogo } from '../loading/logo';

interface Begin {
  canvas: OffscreenCanvas;
  bitmap: ImageBitmap;
  /** When it may begin to move, on the clock that window and worker share. */
  since: number;
  scale: number;
}

/** For the first drawing to be on the screen before the picture under it goes. */
const SHOWN_MS = 34;
const now = () => performance.timeOrigin + performance.now();
let still = false;
let drawStill: (() => void) | null = null;

async function begin({ canvas, bitmap, since, scale }: Begin) {
  const logo: Logo = await loadLogo(bitmap);
  drawStill = () => drawLogo(canvas, logo, 132, 0, { still: true, scale });
  drawStill();
  const from = Math.max(since, now() + SHOWN_MS);
  postMessage(from);
  const frame = () => {
    if (still) return;
    const seconds = (now() - from) / 1000;
    if (seconds > 0) drawLogo(canvas, logo, 132, seconds, { scale });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

addEventListener('message', ({ data }: MessageEvent<Begin | 'still'>) => {
  if (data !== 'still') return void begin(data);
  still = true;
  drawStill?.();
});
